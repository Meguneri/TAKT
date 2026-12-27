//! Auxiliary auth windows belong to the Pinterest section, not the whole app.
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::Manager;

pub const PREFIX: &str = "pinterest-auth-";
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Visibility { Left = 0, Visible = 1, Suspended = 2 }
static VISIBILITY: AtomicU8 = AtomicU8::new(Visibility::Left as u8);
pub fn current() -> Visibility {
    match VISIBILITY.load(Ordering::SeqCst) {
        1 => Visibility::Visible,
        2 => Visibility::Suspended,
        _ => Visibility::Left,
    }
}
pub fn transition(app: &tauri::AppHandle, visibility: Visibility) -> Result<(), String> {
    VISIBILITY.store(visibility as u8, Ordering::SeqCst);
    let mut failure = None;
    for (label, window) in app.webview_windows() {
        if !label.starts_with(PREFIX) { continue; }
        // Preserve an unfinished login behind a temporary local modal. On an
        // explicit return to chats, close it; retain the embedded site's store.
        let result = match visibility {
            Visibility::Visible => window.show(),
            Visibility::Suspended => window.hide(),
            Visibility::Left => {
                // An OAuth page must not keep a window alive via beforeunload.
                let _ = window.hide();
                window.destroy()
            },
        };
        if let Err(error) = result { failure.get_or_insert_with(|| error.to_string()); }
    }
    failure.map_or(Ok(()), Err)
}
