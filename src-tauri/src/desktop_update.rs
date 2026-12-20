use crate::native_api::NativeApi;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const UPDATE_ENDPOINT: &str =
    "https://151.243.181.177/api/app-updates/desktop/{{target}}/{{arch}}/{{current_version}}";

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<VerifiedUpdate>>);

struct VerifiedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    version: String,
    current_version: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase", tag = "event", content = "data")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

#[tauri::command]
pub async fn desktop_update_check(
    app: AppHandle,
    api: State<'_, Arc<NativeApi>>,
    pending: State<'_, PendingUpdate>,
    on_event: Channel<DownloadEvent>,
) -> Result<Option<UpdateMetadata>, String> {
    let cookie = api.session_cookie_header()?;
    let endpoint =
        tauri::Url::parse(UPDATE_ENDPOINT).map_err(|_| "Invalid update endpoint".to_owned())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .header("Cookie", cookie)
        .map_err(|error| error.to_string())?
        .timeout(Duration::from_secs(10 * 60))
        .build()
        .map_err(|error| error.to_string())?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    let metadata = update.as_ref().map(|candidate| UpdateMetadata {
        version: candidate.version.to_string(),
        current_version: candidate.current_version.to_string(),
    });
    let update = {
        let mut slot = pending
            .0
            .lock()
            .map_err(|_| "Update state is unavailable".to_owned())?;
        let Some(update) = update else {
            *slot = None;
            return Ok(None);
        };
        if slot.as_ref().is_some_and(|staged| {
            staged.update.version == update.version && staged.update.signature == update.signature
        }) {
            return Ok(metadata);
        }
        *slot = None;
        update
    };
    let progress = on_event.clone();
    let finished = on_event.clone();
    let mut started = false;
    let bytes = update
        .download(
            move |chunk_length, content_length| {
                if !started {
                    started = true;
                    let _ = progress.send(DownloadEvent::Started { content_length });
                }
                let _ = progress.send(DownloadEvent::Progress { chunk_length });
            },
            move || {
                let _ = finished.send(DownloadEvent::Finished);
            },
        )
        .await
        .map_err(|error| error.to_string())?;
    // The finished event only signals EOF. download() returns after Minisign
    // verification. Only these native-owned bytes may reach install().
    *pending
        .0
        .lock()
        .map_err(|_| "Update state is unavailable".to_owned())? =
        Some(VerifiedUpdate { update, bytes });
    Ok(metadata)
}

#[tauri::command]
pub async fn desktop_update_install(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending
        .0
        .lock()
        .map_err(|_| "Update state is unavailable".to_owned())?;
    let staged = slot
        .as_ref()
        .filter(|staged| staged.update.version == version)
        .ok_or_else(|| "There is no verified pending update".to_owned())?;
    // Only hide the window after saving drafts and locating the verified
    // package. On Windows the updater starts NSIS and exits the process.
    let main = app.get_webview_window("main");
    if let Some(window) = &main {
        let _ = window.hide();
    }
    if let Err(error) = staged.update.install(&staged.bytes) {
        if let Some(window) = main {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return Err(format!("Installation failed: {error}"));
    }
    *slot = None;
    drop(slot);
    #[cfg(not(target_os = "windows"))]
    app.restart();
    #[cfg(target_os = "windows")]
    let _ = app;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_uses_only_tauri_platform_variables_on_the_production_origin() {
        assert_eq!(
            UPDATE_ENDPOINT,
            "https://151.243.181.177/api/app-updates/desktop/{{target}}/{{arch}}/{{current_version}}"
        );
    }
}
