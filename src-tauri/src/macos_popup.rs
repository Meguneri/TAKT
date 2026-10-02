//! Prepare WebKit's supplied popup configuration without replacing its session/opener.
use objc2_foundation::MainThreadMarker;
use objc2_web_kit::WKUserContentController;

pub fn prepare(features: &tauri::webview::NewWindowFeatures) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("Окно входа должно открываться в главном потоке")?;
    // WebKit supplies a configuration whose content controller is shared with
    // the opener. Wry registers `ipc` on each Tauri webview; reusing that
    // controller registers the same name twice and aborts the release process.
    // Replace ONLY the target configuration's content controller, not the
    // opener's controller (never remove its handlers). Keep the exact supplied
    // configuration, related view, process pool and isolated website data store.
    // A fresh controller also prevents inheriting the opener's injected scripts.
    unsafe {
        features.opener().target_configuration
            .setUserContentController(&WKUserContentController::new(mtm));
    }
    Ok(())
}
