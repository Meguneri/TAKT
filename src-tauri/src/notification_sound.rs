#[cfg(any(target_os = "windows", target_os = "macos", test))]
use std::sync::OnceLock;
#[cfg(target_os = "macos")]
use std::{
    io::Write,
    process::{Command, Stdio},
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS, QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_APP};
#[cfg(all(test, target_os = "windows"))]
use windows_sys::Win32::UI::Shell::{QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

#[cfg(target_os = "windows")]
fn foreground_busy(state: i32, own_foreground: bool) -> bool {
    state == QUNS_BUSY && own_foreground
}

#[cfg(target_os = "windows")]
fn notification_state() -> (i32, bool) {
    let mut state = 0;
    if unsafe { SHQueryUserNotificationState(&mut state) } < 0 { return (0, false); }
    let mut process = 0;
    let window = unsafe { GetForegroundWindow() };
    if !window.is_null() { unsafe { GetWindowThreadProcessId(window, &mut process); } }
    (state, process == std::process::id())
}

#[cfg(target_os = "windows")]
pub fn needs_foreground_banner() -> bool {
    let (state, own_foreground) = notification_state();
    foreground_busy(state, own_foreground)
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn only_our_busy_foreground_window_requests_a_banner() {
    for state in 0..=7 {
        assert_eq!(foreground_busy(state, true), state == QUNS_BUSY);
        assert!(!foreground_busy(state, false));
    }
}

#[cfg(target_os = "windows")]
fn sound_allowed(state: i32) -> bool {
    // Fullscreen is a popup policy, not a request to mute enabled app audio.
    // A failed state query (0) must not silently disable notifications either.
    matches!(state, 0 | QUNS_ACCEPTS_NOTIFICATIONS | QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_APP)
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn fullscreen_games_do_not_silence_enabled_message_audio() {
    for state in [QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_APP, QUNS_ACCEPTS_NOTIFICATIONS, 0] {
        assert!(sound_allowed(state), "state={state}");
    }
    for state in [QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME, -1, 99] {
        assert!(!sound_allowed(state), "state={state}");
    }
}

// The same C5/E5 pair and envelopes as the in-app tone, with native gain.
// Memory remains alive for asynchronous WinMM playback; no temporary sound files.
#[cfg(any(target_os = "windows", target_os = "macos", test))]
static INCOMING: OnceLock<Vec<u8>> = OnceLock::new();

fn incoming_wave(master_gain: f64) -> Vec<u8> {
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
        let amplified = (filtered * master_gain).clamp(-0.94, 0.94);
        wave.extend_from_slice(&((amplified * i16::MAX as f64) as i16).to_le_bytes());
    }
    wave
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
const TONE_IDS: [&str; 10] = [
    "classic", "drop", "crystal", "velvet", "orbit", "pulse", "north", "dew", "dusk", "spark",
];

#[cfg(any(target_os = "windows", target_os = "macos", test))]
fn selected_wave(tone: &str) -> &'static [u8] {
    // These bundled mono PCM assets stay immutable for Android channels.
    // Attenuate each desktop tone only on first use. Keep its PCM alive for WinMM.
    static QUIET: [OnceLock<Vec<u8>>; TONE_IDS.len()] = [const { OnceLock::new() }; TONE_IDS.len()];
    let index = TONE_IDS.iter().position(|&id| id == tone).unwrap_or(0);
    QUIET[index].get_or_init(|| {
        let mut wave = original_wave(TONE_IDS[index]).to_vec();
        for sample in wave[44..].chunks_exact_mut(2) {
            let value = (i16::from_le_bytes([sample[0], sample[1]]) as f64 * 0.32).round() as i16;
            sample.copy_from_slice(&value.to_le_bytes());
        }
        wave
    })
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
fn original_wave(tone: &str) -> &'static [u8] {
    match tone {
        "drop" => include_bytes!("../../static/sounds/drop-v1.wav"),
        "crystal" => include_bytes!("../../static/sounds/crystal-v1.wav"),
        "velvet" => include_bytes!("../../static/sounds/velvet-v1.wav"),
        "orbit" => include_bytes!("../../static/sounds/orbit-v1.wav"),
        "pulse" => include_bytes!("../../static/sounds/pulse-v1.wav"),
        "north" => include_bytes!("../../static/sounds/north-v1.wav"),
        "dew" => include_bytes!("../../static/sounds/dew-v1.wav"),
        "dusk" => include_bytes!("../../static/sounds/dusk-v1.wav"),
        "spark" => include_bytes!("../../static/sounds/spark-v1.wav"),
        _ => INCOMING.get_or_init(|| incoming_wave(4.0)),
    }
}

#[cfg(target_os = "windows")]
pub fn play(tone: Option<&str>) -> Result<(), String> {
    let (state, _) = notification_state();
    if !sound_allowed(state) { return Ok(()); }
    let wave = selected_wave(tone.unwrap_or("classic"));
    // Keep the tone in Takt's own audio session. SND_SYSTEM routes it through
    // Windows' separately-muted "System Sounds" mixer and can make a visible
    // toast completely silent even while application audio is enabled.
    // SND_NODEFAULT still prevents Windows' default chime if playback fails.
    let played = unsafe { PlaySoundW(wave.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
    if played == 0 { return Err(std::io::Error::last_os_error().to_string()); }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn play(tone: Option<&str>) -> Result<(), String> {
    // WKWebView can keep WebAudio suspended after launch or wake. afplay uses
    // the normal macOS audio output without requiring a web user gesture.
    // A secure temporary file exists only for the half-second playback.
    let mut audio = tempfile::Builder::new()
        .prefix("takt-notification-")
        .suffix(".wav")
        .tempfile()
        .map_err(|error| error.to_string())?;
    // Use the same attenuated PCM as Windows, without changing system volume.
    audio.write_all(selected_wave(tone.unwrap_or("classic"))).map_err(|error| error.to_string())?;
    audio.flush().map_err(|error| error.to_string())?;
    let status = Command::new("/usr/bin/afplay")
        .args(["-v", "1.0"])
        .arg(audio.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| error.to_string())?;
    if !status.success() { return Err(format!("afplay exited with {status}")); }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn all_desktop_tones_are_quieter_without_modifying_mobile_assets() {
        for id in super::TONE_IDS {
            let original = super::original_wave(id);
            let quiet = super::selected_wave(id);
            assert_eq!(&original[..44], &quiet[..44]);
            for (input, output) in original[44..].chunks_exact(2).zip(quiet[44..].chunks_exact(2)) {
                let input = i16::from_le_bytes([input[0], input[1]]) as f64;
                let output = i16::from_le_bytes([output[0], output[1]]) as f64;
                assert!((output - input * 0.32).abs() <= 0.5);
            }
        }
    }
    #[test]
    fn notification_selection_is_bounded_and_all_tones_are_complete_short_pcm() {
        let mut unique = std::collections::HashSet::new();
        for tone in super::TONE_IDS {
            let wave = super::selected_wave(tone);
            assert_eq!(&wave[..4], b"RIFF");
            assert_eq!(&wave[8..12], b"WAVE");
            assert_eq!(u32::from_le_bytes(wave[40..44].try_into().unwrap()) as usize, wave.len() - 44);
            assert!((25000..70000).contains(&wave.len()));
            assert!(unique.insert(wave.to_vec()));
            let samples: Vec<_> = wave[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
            assert!(samples.iter().map(|v| v.unsigned_abs()).max().unwrap() < 31_000);
            assert_eq!(samples[0], 0);
            assert!(samples.last().unwrap().abs() < 2);
        }
        for invalid in ["", "../file.wav", "https://remote/sound", "DROP"] {
            assert_eq!(super::selected_wave(invalid), super::selected_wave("classic"));
        }
    }

    #[test]
    fn incoming_tone_is_an_audible_complete_pcm_wave() {
        let wave = super::incoming_wave(1.0);
        assert_eq!(&wave[..4], b"RIFF");
        assert_eq!(&wave[8..12], b"WAVE");
        assert_eq!(u32::from_le_bytes(wave[40..44].try_into().unwrap()) as usize, wave.len() - 44);
        let samples: Vec<_> = wave[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let peak = samples.iter().map(|v| v.unsigned_abs()).max().unwrap();
        assert!((6000..15000).contains(&peak));
        assert_eq!(*samples.first().unwrap(), 0);
        assert!(samples.last().unwrap().abs() < 2);
    }

    #[test]
    fn desktop_notification_tone_uses_most_of_the_pcm_range_without_clipping() {
        let quiet = super::incoming_wave(1.0);
        let loud = super::incoming_wave(4.0);
        let peak = |wave: &[u8]| wave[44..]
            .chunks_exact(2)
            .map(|bytes| i16::from_le_bytes([bytes[0], bytes[1]]).unsigned_abs())
            .max()
            .unwrap();
        assert!(peak(&loud) >= 26_000);
        assert!(peak(&loud) > peak(&quiet) * 2);
        assert!(peak(&loud) < i16::MAX as u16);
    }
}
