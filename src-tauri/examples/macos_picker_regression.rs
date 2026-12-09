//! Exercises the real app in WKWebView against a disposable local audit server.
#[cfg(target_os = "macos")]
fn main() {
    use std::time::{Duration, Instant};
    let base = std::env::var("TAKT_WK_FIXTURE_URL").expect("isolated fixture URL");
    let url = tauri::Url::parse(&base).unwrap();
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = "chat.meguneri.takt.picker-regression".into();
    tauri::Builder::default().setup(move |app| {
        tauri::WebviewWindowBuilder::new(app, "picker-audit", tauri::WebviewUrl::External(url))
            .title("Такт — проверка панели (тестовые данные)")
            .inner_size(1280.0, 820.0).incognito(true).disable_drag_drop_handler()
            // The release check can run behind another window. Keep its
            // timers active so occlusion cannot suspend an in-progress check.
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .on_page_load(move |_, payload| {
                println!("WK fixture page: {:?}", payload.event());
            }).build()?;
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let status_file=std::env::var("TAKT_WK_FIXTURE_STATUS").unwrap();
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(90) {
                if let Ok(value)=std::fs::read_to_string(&status_file) {
                    if value=="pass" {println!("PASS: WK emoji, HoTS, stickers and GIF tabs, search, keyboard controls and repeated opening");handle.exit(0);return;}
                    if value.starts_with("fail") {eprintln!("FAIL: {value}");handle.exit(1);return;}
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            eprintln!("FAIL: WK picker did not respond within 90 seconds");handle.exit(1);
        });
        Ok(())
    }).run(context).expect("picker audit runtime");
}
#[cfg(not(target_os = "macos"))]
fn main() {panic!("macOS only");}
