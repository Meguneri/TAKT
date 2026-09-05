fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "set_unread_badge",
                "native_notification_permission",
                "request_native_notification_permission",
                "show_native_notification",
                "open_external_url",
            ])),
    )
    .expect("failed to build Takt")
}
