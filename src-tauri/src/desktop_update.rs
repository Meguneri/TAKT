use crate::native_api::NativeApi;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const UPDATE_ENDPOINT: &str =
    "https://151.243.181.177/api/app-updates/desktop/{{target}}/{{arch}}/{{current_version}}";

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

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
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
    Finished,
}

#[tauri::command]
pub async fn desktop_update_check(
    app: AppHandle,
    api: State<'_, Arc<NativeApi>>,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateMetadata>, String> {
    let cookie = api.session_cookie_header()?;
    let endpoint = tauri::Url::parse(UPDATE_ENDPOINT).map_err(|_| "Invalid update endpoint".to_owned())?;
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
    *pending.0.lock().map_err(|_| "Update state is unavailable".to_owned())? = update;
    Ok(metadata)
}

#[tauri::command]
pub async fn desktop_update_install(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    on_event: Channel<DownloadEvent>,
) -> Result<(), String> {
    let update = pending
        .0
        .lock()
        .map_err(|_| "Update state is unavailable".to_owned())?
        .take()
        .ok_or_else(|| "There is no verified pending update".to_owned())?;
    let progress = on_event.clone();
    let finished = on_event.clone();
    let mut started = false;
    update
        .download_and_install(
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
