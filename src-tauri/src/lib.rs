mod google_return;
mod search_shortcut;
mod crash_diagnostics;
#[cfg(target_os = "windows")]
mod notification_delivery;
#[cfg(target_os = "macos")]
mod pinterest;
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;
#[cfg(not(target_os = "macos"))]
use tauri_plugin_notification::PermissionState;
use tauri_plugin_opener::OpenerExt;

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn notification_avatar_file(app: &tauri::AppHandle, value: &str) -> Option<std::path::PathBuf> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use sha2::{Digest, Sha256};
    use std::fs;

    let (metadata, encoded) = value.split_once(',')?;
    let extension = match metadata {
        "data:image/png;base64" => "png",
        "data:image/jpeg;base64" => "jpg",
        "data:image/webp;base64" => "webp",
        _ => return None,
    };
    if encoded.len() > 1024 * 1024 { return None; }
    let bytes = STANDARD.decode(encoded).ok()?;
    if bytes.is_empty() || bytes.len() > 768 * 1024 { return None; }
    let directory = app.path().app_cache_dir().ok()?.join("notification-avatars");
    fs::create_dir_all(&directory).ok()?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let path = directory.join(format!("{digest}.{extension}"));
    if !path.is_file() { fs::write(&path, bytes).ok()?; }
    prune_notification_avatars(&directory, &path)?;
    Some(path)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn prune_notification_avatars(directory: &std::path::Path, keep: &std::path::Path) -> Option<()> {
    use std::fs;
    let mut files = fs::read_dir(directory).ok()?.filter_map(Result::ok).collect::<Vec<_>>();
    files.sort_by_key(|entry| entry.metadata().and_then(|data| data.modified()).ok());
    let excess = files.len().saturating_sub(32);
    // Keep the file Windows is about to open even when it is the oldest.
    for entry in files.into_iter().filter(|entry| entry.path() != keep).take(excess) {
        let _ = fs::remove_file(entry.path());
    }
    Some(())
}

#[cfg(all(test, any(target_os = "windows", target_os = "macos")))]
mod notification_avatar_tests {
    #[test]
    fn cleanup_keeps_the_portrait_selected_for_the_current_toast() {
        let directory = tempfile::tempdir().unwrap();
        let keep = directory.path().join("current.png");
        std::fs::write(&keep, b"portrait").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        for index in 0..40 { std::fs::write(directory.path().join(format!("{index}.png")), b"other").unwrap(); }
        super::prune_notification_avatars(directory.path(), &keep).unwrap();
        assert_eq!(std::fs::read(&keep).unwrap(), b"portrait");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 32);
    }
}

#[cfg(target_os = "windows")]
fn set_titlebar_icon(window: &tauri::Window) -> tauri::Result<()> {
    // Windows can reuse ICON_SMALL on compact taskbars. Supplying the exact
    // 16px caption raster makes Explorer enlarge that tiny bitmap and exposes
    // jagged edges, so retain enough source pixels for both consumers.
    let requested = ((16.0 * window.scale_factor()?).round() as u32).max(32);
    let variants: &[(u32, &[u8])] = &[
        (16, include_bytes!("../icons/caption-16.rgba")),
        (20, include_bytes!("../icons/caption-20.rgba")),
        (24, include_bytes!("../icons/caption-24.rgba")),
        (28, include_bytes!("../icons/caption-28.rgba")),
        (32, include_bytes!("../icons/caption-32.rgba")),
        (40, include_bytes!("../icons/caption-40.rgba")),
        (48, include_bytes!("../icons/caption-48.rgba")),
        (64, include_bytes!("../icons/caption-64.rgba")),
    ];
    let (size, pixels) = variants.iter().min_by_key(|(size, _)| size.abs_diff(requested)).unwrap();
    // Tauri/tao updates ICON_SMALL only; keep that source at least 32px while
    // the executable's multi-size ICO remains the independent ICON_BIG.
    window.set_icon(tauri::image::Image::new_owned(pixels.to_vec(), *size, *size))
}

mod native_api;
#[cfg(desktop)]
mod desktop_update;
mod native_download;
mod native_request;
#[cfg(target_os = "macos")]
mod macos_notification;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod notification_sound;
mod private_mls;
mod private_relay;
mod private_review;
mod private_vault;
use native_api::{native_cache_stats, native_transport_token, NativeApi};
use private_mls::{
    initialize_private_mls, private_mls_acknowledge, private_mls_add_member,
    private_mls_create_group, private_mls_encrypt, private_mls_identity, private_mls_join_group,
    private_mls_process, private_mls_public_bundle, PrivateMls,
};
use private_relay::{
    private_relay_create_mailbox, private_relay_delete, private_relay_get, private_relay_put,
    PrivateRelay,
};
use private_vault::{lock_private_vault, unlock_private_vault, PrivateVault};

fn external_web_url(value: &str) -> Result<tauri::Url, String> {
    if value.len() > 8192 || value.chars().any(char::is_control) {
        return Err("Invalid web URL".into());
    }
    let url = tauri::Url::parse(value).map_err(|_| "Invalid web URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP(S) links without credentials are allowed".into());
    }
    Ok(url)
}

#[tauri::command]
async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = external_web_url(&url)?;
    // Android's plugin bridge waits for the UI response; never wait on the UI thread.
    tauri::async_runtime::spawn_blocking(move || {
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn native_window_control(window: tauri::Window, action: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Window controls are restricted to the main window".into());
    }
    #[cfg(target_os = "windows")]
    let result = match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" => match window.is_maximized() {
            Ok(true) => window.unmaximize(),
            Ok(false) => window.maximize(),
            Err(error) => Err(error),
        },
        "close" => window.close(),
        _ => return Err("Unsupported window control".into()),
    };
    #[cfg(target_os = "windows")]
    return result.map_err(|error| error.to_string());
    #[cfg(not(target_os = "windows"))]
    { let _ = action; Err("Custom window controls are available on Windows".into()) }
}

#[cfg(test)]
mod external_link_tests {
    use super::external_web_url;

    #[test]
    fn accepts_web_links_with_query_fragment_and_unicode() {
        for value in [
            "https://example.com/a?q=1&b=2#part",
            "http://example.com",
            "https://пример.рф/путь",
        ] {
            assert!(external_web_url(value).is_ok());
        }
    }

    #[test]
    fn rejects_files_commands_credentials_and_control_characters() {
        for value in [
            "javascript:alert(1)",
            "file:///C:/Windows",
            "shell:AppsFolder",
            "intent://test",
            "data:text/html,hi",
            "https://user:password@example.com",
            "https://example.com\n",
            "not a url",
        ] {
            assert!(external_web_url(value).is_err(), "{value}");
        }
        assert!(external_web_url(&format!("https://example.com/{}", "a".repeat(8192))).is_err());
    }
}

#[cfg(target_os = "windows")]
fn badge_glyph(character: char) -> [&'static str; 5] {
    match character {
        '0' => ["111", "101", "101", "101", "111"],
        '1' => ["010", "110", "010", "010", "111"],
        '2' => ["111", "001", "111", "100", "111"],
        '3' => ["111", "001", "111", "001", "111"],
        '4' => ["101", "101", "111", "001", "001"],
        '5' => ["111", "100", "111", "001", "111"],
        '6' => ["111", "100", "111", "101", "111"],
        '7' => ["111", "001", "010", "010", "010"],
        '8' => ["111", "101", "111", "101", "111"],
        '9' => ["111", "101", "111", "001", "111"],
        '+' => ["000", "010", "111", "010", "000"],
        _ => ["000", "000", "000", "000", "000"],
    }
}

#[cfg(target_os = "windows")]
fn unread_badge_icon(count: u32) -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    let mut pixels = vec![0; (SIZE * SIZE * 4) as usize];
    if count == 0 {
        return tauri::image::Image::new_owned(pixels, SIZE, SIZE);
    }
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - 15.5;
            let dy = y as f32 - 15.5;
            let distance = (dx * dx + dy * dy).sqrt();
            if distance > 14.0 {
                continue;
            }
            let offset = ((y * SIZE + x) * 4) as usize;
            let color = if distance > 12.5 {
                [190, 38, 45, 255]
            } else {
                [242, 58, 66, 255]
            };
            pixels[offset..offset + 4].copy_from_slice(&color);
        }
    }

    let label = if count > 9 {
        "9+".to_string()
    } else {
        count.max(1).to_string()
    };
    let characters: Vec<char> = label.chars().collect();
    let scale = 3;
    let glyph_width = 3 * scale;
    let gap = scale;
    let label_width = characters.len() as u32 * glyph_width + (characters.len() as u32 - 1) * gap;
    let start_x = 16 - label_width / 2;
    let start_y = 9;
    for (glyph_index, character) in characters.into_iter().enumerate() {
        for (row, pattern) in badge_glyph(character).into_iter().enumerate() {
            for (column, pixel) in pattern.bytes().enumerate() {
                if pixel != b'1' {
                    continue;
                }
                let origin_x =
                    start_x + glyph_index as u32 * (glyph_width + gap) + column as u32 * scale;
                let origin_y = start_y + row as u32 * scale;
                for y in origin_y..origin_y + scale {
                    for x in origin_x..origin_x + scale {
                        let offset = ((y * SIZE + x) * 4) as usize;
                        pixels[offset..offset + 4].copy_from_slice(&[255, 255, 255, 255]);
                    }
                }
            }
        }
    }
    tauri::image::Image::new_owned(pixels, SIZE, SIZE)
}

#[tauri::command]
fn set_unread_badge(window: tauri::Window, count: u32) -> Result<(), String> {
    let count = count.min(999);
    #[cfg(target_os = "windows")]
    {
        // Explorer may retain the pinned app icon instead of WM_SETICON updates.
        // Use the taskbar's dedicated unread overlay and leave the app icon intact.
        return window
            .set_overlay_icon((count > 0).then(|| unread_badge_icon(count)))
            .map_err(|error| error.to_string());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let badge = (count > 0).then_some(i64::from(count));
        return window
            .set_badge_count(badge)
            .map_err(|error| error.to_string());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, count);
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
fn permission_label(state: PermissionState) -> &'static str {
    if state == PermissionState::Granted {
        "granted"
    } else if state == PermissionState::Denied {
        "denied"
    } else {
        "default"
    }
}

#[tauri::command]
async fn native_notification_permission(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let _ = app;
            macos_notification::permission(false)
        }
        #[cfg(not(target_os = "macos"))]
        app.notification()
            .permission_state()
            .map(permission_label)
            .map(str::to_string)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn request_native_notification_permission(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let _ = app;
            macos_notification::permission(true)
        }
        #[cfg(not(target_os = "macos"))]
        app.notification()
            .request_permission()
            .map(permission_label)
            .map(str::to_string)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn play_native_notification_sound(tone: Option<String>) -> Result<(), String> {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    tauri::async_runtime::spawn_blocking(move || notification_sound::play(tone.as_deref()))
        .await
        .map_err(|error| error.to_string())??;
    Ok(())
}

#[tauri::command]
async fn show_native_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    avatar: Option<String>,
    sound: Option<bool>,
    tone: Option<String>,
    chat_id: Option<i64>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let title = title.trim().chars().take(120).collect::<String>();
        let body = body.trim().chars().take(500).collect::<String>();
        #[cfg(target_os = "windows")]
        {
            use std::path::Path;
            use winrt_notification::{IconCrop, Toast};

            let title = notification_delivery::xml_text(&title);
            let body = notification_delivery::xml_text(&body);
            let mut notification = Toast::new(&app.config().identifier)
                .sound(None)
                .title(if title.is_empty() {
                    "Такт"
                } else {
                    title.as_str()
                })
                .text2(if body.is_empty() {
                    "Новое сообщение"
                } else {
                    body.as_str()
                });
            if let Some(chat_id) = chat_id.filter(|id| *id > 0) {
                let activate_app = app.clone();
                notification = notification.on_activated(move |_| {
                    if let Some(window) = activate_app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                        let _ = window.eval(format!(
                            "window.dispatchEvent(new CustomEvent('takt-open-chat', {{ detail: {{ chatId: {} }} }}))",
                            chat_id
                        ));
                    }
                    Ok(())
                });
            }
            if let Some(path) = avatar
                .as_deref()
                .and_then(|value| notification_avatar_file(&app, value))
            {
                // appLogoOverride is the compact sender portrait beside the text.
                // A regular toast image is rendered as a large card below the body.
                notification = notification.icon(Path::new(&path), IconCrop::Circular, "");
            }
            return notification_delivery::deliver(
                || notification.show().map_err(|error| error.to_string()),
                || if sound.unwrap_or(true) { notification_sound::play(tone.as_deref()) } else { Ok(()) },
                || !notification_sound::needs_foreground_banner(),
            );
        }
        #[cfg(not(target_os = "windows"))]
        {
        #[cfg(target_os = "macos")]
        {
            macos_notification::enable_foreground_presentation()?;
            if let Some(path) = avatar
                .as_deref()
                .and_then(|value| notification_avatar_file(&app, value))
            {
                macos_notification::show_with_sender_avatar(
                    if title.is_empty() { "Такт" } else { title.as_str() },
                    if body.is_empty() { "Новое сообщение" } else { body.as_str() },
                    &path,
                )?;
                if sound.unwrap_or(true) { notification_sound::play(tone.as_deref())?; }
                return Ok(serde_json::Value::Bool(true));
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = avatar;
        let notification = app.notification()
            .builder()
            .title(if title.is_empty() {
                "Такт"
            } else {
                title.as_str()
            })
            .body(if body.is_empty() {
                "Новое сообщение"
            } else {
                body.as_str()
            });
        notification.show().map_err(|error| error.to_string())?;
        #[cfg(target_os = "macos")]
        if sound.unwrap_or(true) { notification_sound::play(tone.as_deref())?; }
        #[cfg(not(target_os = "macos"))]
        let _ = sound;
        Ok(serde_json::Value::Bool(true))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let native_api = NativeApi::new().expect("failed to initialize native API transport");
    let private_relay = PrivateRelay::new().expect("failed to initialize private relay");
    let protocol_api = native_api.clone();
    let setup_api = native_api.clone();
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(
            "takt-api",
            move |context, request, responder| {
                if context.webview_label() != "main" {
                    responder.respond(tauri::http::Response::builder().status(403).body(Vec::<u8>::new()).unwrap());
                    return;
                }
                let api = protocol_api.clone();
                std::thread::spawn(move || responder.respond(api.handle(request)));
            },
        )
        .manage(native_api)
        .manage(native_request::NativeRequests::default())
        .manage(private_relay)
        .manage(private_review::PrivateReview::default())
        .manage(PrivateMls::default())
        .manage(PrivateVault::default())
        .setup(move |app| {
            #[cfg(desktop)]
            {
                let updater = tauri_plugin_updater::Builder::new();
                let updater = if let Some(public_key) = option_env!("TAKT_UPDATER_PUBLIC_KEY") {
                    updater.pubkey(public_key)
                } else {
                    updater
                };
                app.handle().plugin(updater.build())?;
                app.manage(desktop_update::PendingUpdate::default());
            }
            let directory = app.path().app_local_data_dir()?;
            crash_diagnostics::install(directory.join("diagnostics"));
            setup_api
                .configure_storage(&directory)
                .map_err(std::io::Error::other)?;
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                window.set_decorations(false)?;
                set_titlebar_icon(&window.as_ref().window())?;
                search_shortcut::install(&window)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "windows")]
            if matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. }) {
                let _ = set_titlebar_icon(window);
            }
            #[cfg(not(target_os = "windows"))]
            let _ = (window, event);
        })
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            set_unread_badge,
            native_notification_permission,
            request_native_notification_permission,
            play_native_notification_sound,
            show_native_notification,
            open_external_url,
            google_return::begin_google_return,
            native_window_control,
            #[cfg(target_os = "macos")]
            pinterest::pinterest_open,
            #[cfg(target_os = "macos")]
            pinterest::pinterest_control,
            unlock_private_vault,
            lock_private_vault,
            initialize_private_mls,
            private_mls_identity,
            private_mls_public_bundle,
            private_mls_create_group,
            private_mls_add_member,
            private_mls_join_group,
            private_mls_encrypt,
            private_mls_process,
            private_mls_acknowledge,
            private_review::private_review_available,
            private_review::private_review_command,
            private_relay_create_mailbox,
            private_relay_put,
            private_relay_get,
            private_relay_delete,
            native_transport_token,
            native_cache_stats,
            native_download::native_download_attachment,
            native_request::native_request_start,
            native_request::native_request_chunk,
            native_request::native_request_capabilities,
            native_request::native_request_binary_chunk,
            native_request::native_request_cancel,
            #[cfg(desktop)]
            desktop_update::desktop_update_check,
            #[cfg(desktop)]
            desktop_update::desktop_update_install,
        ])
        .run({
            #[cfg(target_os = "android")]
            {
                tauri::tauri_build_context!()
            }
            #[cfg(not(target_os = "android"))]
            {
                tauri::generate_context!()
            }
        })
        .expect("failed to run Takt");
}
