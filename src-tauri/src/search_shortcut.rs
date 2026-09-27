// Only claim Ctrl+F. Copy/paste, zoom, refresh and other browser keys keep
// their existing behavior. Virtual-key F is independent of keyboard layout.
#[cfg(any(windows, test))]
fn is_message_search_key(key: u32, control: bool, shift: bool, alt: bool) -> bool {
    key == 0x46 && control && !shift && !alt
}

#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
        },
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_SHIFT, VK_MENU};
    let target = window.clone();
    window.with_webview(move |webview| unsafe {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()); };
            let mut key = 0;
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
            args.VirtualKey(&mut key)?;
            args.KeyEventKind(&mut kind)?;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || !is_message_search_key(key, GetKeyState(VK_CONTROL as i32) < 0,
                    GetKeyState(VK_SHIFT as i32) < 0, GetKeyState(VK_MENU as i32) < 0) {
                return Ok(());
            }
            args.SetHandled(true)?;
            let mut physical = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut physical)?;
            if !physical.WasKeyDown.as_bool() {
                let target = target.clone();
                // WebView2 blocks cross-process COM calls during this callback.
                // Dispatch script from another task after marking the key handled.
                tauri::async_runtime::spawn(async move {
                    let _ = target.eval("window.dispatchEvent(new Event('takt:search-current-chat'))");
                });
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(error) = webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) {
            eprintln!("Could not install message search shortcut: {error}");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::is_message_search_key;
    #[test]
    fn search_claims_only_unmodified_control_f() {
        assert!(is_message_search_key(0x46, true, false, false));
        for key in [0x43, 0x56, 0x52, 0x72, 0xBB] {
            assert!(!is_message_search_key(key, true, false, false));
        }
        assert!(!is_message_search_key(0x46, false, false, false));
        assert!(!is_message_search_key(0x46, true, true, false));
        assert!(!is_message_search_key(0x46, true, false, true));
    }
}
