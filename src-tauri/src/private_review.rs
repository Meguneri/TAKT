//! The normal build has no private-chat engine and can only report unavailable.
//! Gate on a Cargo feature, never on a server-controlled preference or URL.
#[cfg(not(feature = "private-review"))]
#[derive(Default)]
pub struct PrivateReview;

#[cfg(feature = "private-review")]
pub struct PrivateReview(std::sync::Arc<std::sync::Mutex<takt_private::bridge::Bridge>>);

#[cfg(feature = "private-review")]
impl Default for PrivateReview {
    fn default() -> Self {
        let value = Self(Default::default());
        let weak = std::sync::Arc::downgrade(&value.0);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(15));
            let Some(state) = weak.upgrade() else { break };
            if let Ok(mut active) = state.try_lock() {
                active.expire();
            };
        });
        value
    }
}

#[tauri::command]
pub fn private_review_available() -> bool {
    cfg!(feature = "private-review")
}

#[tauri::command]
pub async fn private_review_command(
    app: tauri::AppHandle,
    state: tauri::State<'_, PrivateReview>,
    relay: tauri::State<'_, crate::private_relay::PrivateRelay>,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    #[cfg(not(feature = "private-review"))]
    {
        let _ = (app, state, relay, request);
        Err("unavailable".into())
    }
    #[cfg(feature = "private-review")]
    {
        use tauri::Manager;
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "storage")?
            .join("private-rooms-v1");
        let state = state.inner().0.clone();
        let relay = relay.inner().clone();
        let op = request
            .pointer("/command/op")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let backup = op == "backup";
        let save = op == "archive_file"
            || (op == "file"
                && request.pointer("/command/preview") == Some(&serde_json::Value::Bool(false)));
        let command = serde_json::from_value(request).map_err(|_| "invalid")?;
        tauri::async_runtime::spawn_blocking(move || {
            let mut current = state.lock().map_err(|_| "locked".to_owned())?;
            let output = current.run(&root, &relay, command).map_err(|error| {
                serde_json::to_value(error)
                    .ok()
                    .and_then(|e| e.as_str().map(str::to_owned))
                    .unwrap_or_else(|| "invalid".into())
            })?;
            if backup {
                crate::native_download::export_private(
                    &app,
                    "",
                    output.as_str().ok_or("invalid")?,
                    true,
                )
            } else if save {
                crate::native_download::export_private(
                    &app,
                    output["name"].as_str().ok_or("invalid")?,
                    output["data"].as_str().ok_or("invalid")?,
                    false,
                )
            } else {
                Ok(output)
            }
        })
        .await
        .map_err(|_| "unavailable".to_owned())?
    }
}
