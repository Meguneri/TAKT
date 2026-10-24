//! Keep toast acceptance separate from optional audio: retry only a failed post.
// Toasts use XML 1.0. Escaping markup does not make C0 controls or FFFE/FFFF
// legal XML. Normalize only the notification copy, never stored chat content.
pub fn xml_text(value: &str) -> String {
    value.chars().map(|ch| match ch {
        '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}' => ch,
        _ => ' ',
    }).collect::<String>().trim().to_owned()
}

pub fn deliver(
    post: impl FnOnce() -> Result<(), String>,
    sound: impl FnOnce() -> Result<(), String>,
    system_popup: impl FnOnce() -> bool,
) -> Result<serde_json::Value, String> {
    post().map_err(|error| format!("notification-show-failed: {error}"))?;
    let sound_failed = sound().is_err();
    Ok(serde_json::json!({ "systemPopup": system_popup(), "soundFailed": sound_failed }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xml_text_keeps_unicode_and_line_breaks_but_replaces_invalid_controls() {
        let original = "Привет 👨‍👩‍👧‍👦 & <мир>\nстрока\tслово\rконец";
        assert_eq!(xml_text(original), original);
        assert_eq!(xml_text("один\0два\u{b}три\u{fffe}четыре\u{ffff}пять"), "один два три четыре пять");
        assert_eq!(xml_text("\0\u{1f}\u{fffe}"), "");
        for ch in (0..32).filter_map(char::from_u32) {
            let clean = xml_text(&format!("a{ch}b"));
            assert_eq!(clean, if ['\t', '\n', '\r'].contains(&ch) { format!("a{ch}b") } else { "a b".to_owned() });
        }
    }

    #[test]
    fn native_json_requires_complete_unicode_characters() {
        assert!(serde_json::from_str::<String>(r#""\ud83d""#).is_err());
        assert_eq!(serde_json::from_str::<String>(r#""\ud83d\ude42""#).unwrap(), "🙂");
    }

    #[test]
    fn failed_post_is_identifiable_and_never_plays_sound() {
        let result = deliver(|| Err("unavailable".into()), || panic!("No sound before acceptance"), || true);
        assert_eq!(result.unwrap_err(), "notification-show-failed: unavailable");
    }

    #[test]
    fn sound_failure_preserves_success_and_foreground_fallback() {
        for popup in [true, false] {
            let outcome = deliver(|| Ok(()), || Err("audio unavailable".into()), || popup).unwrap();
            assert_eq!(outcome, serde_json::json!({ "systemPopup": popup, "soundFailed": true }));
        }
    }

    #[test]
    fn successful_delivery_posts_then_plays_once() {
        let events = std::cell::RefCell::new(Vec::new());
        let outcome = deliver(
            || { events.borrow_mut().push("post"); Ok(()) },
            || { events.borrow_mut().push("sound"); Ok(()) },
            || { events.borrow_mut().push("presentation"); false },
        ).unwrap();
        assert_eq!(*events.borrow(), ["post", "sound", "presentation"]);
        assert_eq!(outcome, serde_json::json!({ "systemPopup": false, "soundFailed": false }));
    }
}
