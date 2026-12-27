//! Embedded macOS surface. Only local main controls it; the external site has no IPC.
use std::sync::{Mutex, atomic::{AtomicU64, Ordering}};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

#[path = "macos_popup.rs"]
mod macos_popup;
#[path = "pinterest_policy.rs"]
mod policy;
#[path = "pinterest_windows.rs"]
mod pinterest_windows;
use pinterest_windows::Visibility;
use policy::Owner;

const SITE: &str = "pinterest-site";
static OPEN_LOCK: Mutex<Option<Owner>> = Mutex::new(None);
static SITE_SERIAL: AtomicU64 = AtomicU64::new(1);
static POPUP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceRect {
    x: f64, y: f64, width: f64, height: f64, viewport_width: f64, viewport_height: f64,
}
impl SurfaceRect {
    fn valid(&self) -> bool {
        [self.x, self.y, self.width, self.height, self.viewport_width, self.viewport_height].iter().all(|v| v.is_finite())
            && self.x >= 0.0 && self.y >= 0.0 && self.width >= 1.0 && self.height >= 1.0
            && self.viewport_width > 0.0 && self.viewport_height > 0.0
            && self.x + self.width <= self.viewport_width + 1.0
            && self.y + self.height <= self.viewport_height + 1.0
    }
}
fn web_url(value: &str) -> Option<tauri::Url> {
    let url = super::external_web_url(value).ok()?;
    (url.scheme() == "https" && url.port().is_none()).then_some(url)
}
fn pinterest_url(url: &tauri::Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(|host| host == "pinterest.com" || host.ends_with(".pinterest.com"))
        && url.username().is_empty() && url.password().is_none() && url.port().is_none()
}
fn captcha_url(url: &tauri::Url) -> bool {
    url.scheme() == "https" && url.path().starts_with("/recaptcha/")
        && url.host_str().is_some_and(|host| matches!(host, "www.google.com" | "www.recaptcha.net" | "recaptcha.google.com"))
}
fn navigation_allowed(url: &tauri::Url) -> bool {
    if url.as_str() == "about:blank" { return true; } // empty child frames, no native rights
    url.username().is_empty() && url.password().is_none() && url.port().is_none() &&
        (pinterest_url(url) || captcha_url(url) || (url.scheme() == "https" && url.host_str().is_some_and(|host|
        matches!(host, "accounts.google.com" | "appleid.apple.com" | "www.facebook.com"))))
}
fn pin_link(url: &tauri::Url) -> Result<String, String> {
    if !pinterest_url(url) || !url.path().starts_with("/pin/") { return Err("Сначала откройте пин, который хотите передать в чат".into()); }
    let pin = policy::pin_digits(url.host_str().unwrap_or_default(), url.path()).ok_or("Не удалось определить ссылку на пин")?;
    Ok(format!("https://www.pinterest.com/pin/{pin}/"))
}
fn trusted(caller: &tauri::Webview) -> Result<(), String> {
    let url = caller.url().map_err(|_| "Не удалось проверить окно")?;
    if caller.label() != "main" || url.scheme() != "tauri" || url.host_str() != Some("localhost") {
        return Err("Недоступно из внешнего сайта".into());
    }
    Ok(())
}
fn supported() -> bool {
    // Separate persistent WKWebsiteDataStore requires macOS 14+. Never silently share Takt cookies.
    std::process::Command::new("/usr/bin/sw_vers").arg("-productVersion").output().ok().filter(|v| v.status.success())
        .and_then(|v| String::from_utf8(v.stdout).ok()).and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
        .is_some_and(|major| major >= 14)
}
fn bounds(app: &tauri::AppHandle, rect: &SurfaceRect) -> Result<tauri::Rect, String> {
    if !rect.valid() { return Err("Недопустимый размер области Pinterest".into()); }
    let main = app.get_webview("main").ok_or("Окно закрыто")?;
    let scale = main.window().scale_factor().map_err(|e| e.to_string())?;
    let root = main.bounds().map_err(|e| e.to_string())?;
    let origin = root.position.to_logical::<f64>(scale);
    let size = root.size.to_logical::<f64>(scale);
    // DOM coords are relative to main WKWebView, not the native outer window.
    // This includes the real titlebar inset instead of a guessed constant.
    let sx = size.width / rect.viewport_width;
    let sy = size.height / rect.viewport_height;
    Ok(tauri::Rect {position: tauri::LogicalPosition::new(origin.x + rect.x * sx, origin.y + rect.y * sy).into(),
        size: tauri::LogicalSize::new(rect.width * sx, rect.height * sy).into()})
}
fn allow_or_external(app: &tauri::AppHandle, url: &tauri::Url, serial: u64) -> bool {
    if SITE_SERIAL.load(Ordering::SeqCst) != serial { return false; }
    if navigation_allowed(url) { return true; }
    if pinterest_windows::current() != Visibility::Visible { return false; }
    if let Some(url) = web_url(url.as_str()) { let _ = app.opener().open_url(url.as_str(), None::<&str>); }
    false
}

fn popup_response(app: &tauri::AppHandle, url: tauri::Url, features: tauri::webview::NewWindowFeatures, serial: u64) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    if SITE_SERIAL.load(Ordering::SeqCst) != serial || pinterest_windows::current() == Visibility::Left {
        return tauri::webview::NewWindowResponse::Deny;
    }
    // OAuth providers may first create an empty target and navigate it later.
    // about:blank is harmless; every subsequent navigation uses the same policy.
    if navigation_allowed(&url) {
        let result = macos_popup::prepare(&features).map_err(str::to_string).and_then(|()| {
            let label = format!("{}{}", pinterest_windows::PREFIX, POPUP_ID.fetch_add(1, Ordering::Relaxed));
            let nav_handle = app.clone();
            let nested_handle = app.clone();
            tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url))
                .window_features(features).title("Вход в Pinterest").inner_size(520.0, 680.0)
                .visible(pinterest_windows::current() == Visibility::Visible)
                .focused(pinterest_windows::current() == Visibility::Visible)
                .on_navigation(move |url| allow_or_external(&nav_handle, url, serial))
                .on_new_window(move |url, features| popup_response(&nested_handle, url, features, serial))
                .build().map_err(|e| e.to_string())
        });
        if let Ok(window) = result {
            // A leave request may arrive while the main thread builds a popup.
            if SITE_SERIAL.load(Ordering::SeqCst) != serial || pinterest_windows::current() == Visibility::Left {
                let _ = window.destroy();
                return tauri::webview::NewWindowResponse::Deny;
            }
            if pinterest_windows::current() == Visibility::Suspended { let _ = window.hide(); }
            return tauri::webview::NewWindowResponse::Create {window};
        }
        let _ = app.emit_to("main", "pinterest-error", "Не удалось открыть встроенное окно входа. Используйте «В браузере»." );
    } else { allow_or_external(app, &url, serial); }
    tauri::webview::NewWindowResponse::Deny
}

fn retire(app: &tauri::AppHandle, active: &mut Option<Owner>) -> Result<(), String> {
    SITE_SERIAL.fetch_add(1, Ordering::SeqCst);
    *active = None;
    let popups = pinterest_windows::transition(app, Visibility::Left);
    if let Some(site) = app.get_webview(SITE) {
        let _ = site.hide();
        site.close().map_err(|e| e.to_string())?;
    }
    popups
}

#[tauri::command]
pub async fn pinterest_open(app: tauri::AppHandle, webview: tauri::Webview, rect: SurfaceRect, user_id: u64, generation: u64) -> Result<(), String> {
    trusted(&webview)?;
    let owner = Owner::checked(user_id, generation)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut active = OPEN_LOCK.lock().map_err(|_| "Не удалось открыть Pinterest")?;
        let area = bounds(&app, &rect)?;
        if *active == Some(owner) {
            if let Some(site) = app.get_webview(SITE) { return site.set_bounds(area).map_err(|e| e.to_string()); }
        }
        retire(&app, &mut active)?;
        if !supported() { return Err("Изолированный Pinterest требует macOS 14 или новее. Можно открыть pinterest.com в браузере.".into()); }
        let serial = SITE_SERIAL.load(Ordering::SeqCst);
        let handle = app.clone();
        let popup_handle = app.clone();
        let load_handle = app.clone();
        let site = tauri::webview::WebviewBuilder::new(SITE, tauri::WebviewUrl::External(tauri::Url::parse("https://www.pinterest.com/").unwrap()))
            .data_store_identifier(owner.store_id())
            .on_navigation(move |url| allow_or_external(&handle, url, serial))
            .on_new_window(move |url, features| popup_response(&popup_handle, url, features, serial))
            .on_page_load(move |_, payload| {
                if SITE_SERIAL.load(Ordering::SeqCst) != serial { return; }
                let _ = load_handle.emit_to("main", "pinterest-load", matches!(payload.event(), tauri::webview::PageLoadEvent::Finished));
            });
        let child = app.get_window("main").ok_or("Окно закрыто")?.add_child(site, area.position, area.size).map_err(|e| e.to_string())?;
        if let Err(error) = child.hide() {
            let _ = child.close();
            return Err(error.to_string());
        }
        *active = Some(owner);
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pinterest_control(app: tauri::AppHandle, webview: tauri::Webview, action: String, rect: Option<SurfaceRect>, user_id: u64, generation: u64) -> Result<Option<String>, String> {
    trusted(&webview)?;
    let owner = Owner::checked(user_id, generation)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut active = OPEN_LOCK.lock().map_err(|_| "Не удалось открыть Pinterest")?;
        if *active != Some(owner) {
            return if matches!(action.as_str(), "hide" | "leave" | "reset") { Ok(None) } else { Err("Pinterest ещё не открыт".into()) };
        }
        if action == "reset" { return retire(&app, &mut active).map(|()| None); }
        control(&app, &action, rect)
    }).await.map_err(|e| e.to_string())?
}
fn control(app: &tauri::AppHandle, action: &str, rect: Option<SurfaceRect>) -> Result<Option<String>, String> {
    if action == "hide" || action == "leave" {
        let popups = pinterest_windows::transition(app, if action == "leave" { Visibility::Left } else { Visibility::Suspended });
        let site = app.get_webview(SITE).map_or(Ok(()), |site| site.hide().map_err(|e| e.to_string()));
        return site.and(popups).map(|()| None);
    }
    let Some(site) = app.get_webview(SITE) else {
        return Err("Pinterest ещё не открыт".into());
    };
    if action != "show" && pinterest_windows::current() != Visibility::Visible {
        return Err("Pinterest ещё не открыт".into());
    }
    match action {
        "show" => {
            let area = bounds(app, &rect.ok_or("Не указан размер области")?)?;
            site.set_bounds(area).map_err(|e| e.to_string())?;
            pinterest_windows::transition(app, Visibility::Visible)?;
            site.show()
        }
        "back" => site.eval("history.back()"),
        "forward" => site.eval("history.forward()"),
        "reload" => site.eval("location.reload()"),
        "share" => {
            // Reply only to this invocation. A later login must never receive the selected pin.
            return pin_link(&site.url().map_err(|e| e.to_string())?).map(Some);
        }
        "external" => {
            let url = web_url(site.url().map_err(|e| e.to_string())?.as_str()).ok_or("Недопустимая ссылка")?;
            if !pinterest_url(&url) { return Err("Недопустимая ссылка".into()); }
            app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| e.to_string())?;
            return Ok(None);
        }
        _ => return Err("Неизвестное действие".into()),
    }.map(|()| None).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pin_handoff_drops_tracking_and_rejects_non_pins() {
        assert_eq!(pin_link(&tauri::Url::parse("https://ru.pinterest.com/pin/123/?tracking=private#fragment").unwrap()).unwrap(), "https://www.pinterest.com/pin/123/");
        for value in ["https://www.pinterest.com/", "https://www.pinterest.com/pin/abc/", "https://www.pinterest.com/pin/123/extra/",
            "https://www.pinterest.com/pin//pin/123/", "https://www.pinterest.com/pin/123//", "https://www.pinterest.com:9001/pin/123/",
            "https://a:b@www.pinterest.com/pin/123/", "https://other.pinterest.com/pin/123/", "https://evil.test/pin/123/"] {
            assert!(pin_link(&tauri::Url::parse(value).unwrap()).is_err());
        }
    }
    #[test]
    fn captcha_stays_embedded_without_allowing_all_of_google() {
        for value in ["https://www.google.com/recaptcha/api2/anchor?k=key", "https://www.recaptcha.net/recaptcha/api2/bframe", "about:blank"] { assert!(navigation_allowed(&tauri::Url::parse(value).unwrap())); }
        for value in ["https://www.google.com/search?q=test", "https://www.google.com/recaptcha-evil/", "https://www.google.com.evil.test/recaptcha/", "https://a:b@www.google.com/recaptcha/"] { assert!(!navigation_allowed(&tauri::Url::parse(value).unwrap())); }
    }
    #[test]
    fn remote_policy_keeps_messenger_and_custom_protocols_out() {
        for value in ["https://www.pinterest.com/pin/123/", "https://ru.pinterest.com/", "https://accounts.google.com/"] { assert!(navigation_allowed(&tauri::Url::parse(value).unwrap())); }
        for value in ["https://pinterest.com.evil.test/", "https://evilpinterest.com/", "tauri://localhost/", "takt-api://localhost/",
            "https://accounts.google.com:8080/", "https://www.google.com:9090/recaptcha/anchor", "https://www.pinterest.com:8443/",
            "file:///tmp/a", "http://pinterest.com/", "https://a:b@pinterest.com/"] {
            assert!(!navigation_allowed(&tauri::Url::parse(value).unwrap()));
        }
    }
    #[test]
    fn geometry_rejects_nonfinite_and_off_window_rectangles() {
        let mut rect = SurfaceRect {x: 100.0, y: 52.0, width: 600.0, height: 700.0, viewport_width: 800.0, viewport_height: 800.0};
        assert!(rect.valid()); rect.width = f64::INFINITY; assert!(!rect.valid());
        rect.width = 900.0; assert!(!rect.valid()); rect.width = 600.0; rect.y = -1.0; assert!(!rect.valid());
    }
}
