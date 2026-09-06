fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "set_unread_badge",
            "native_notification_permission",
            "request_native_notification_permission",
            "show_native_notification",
            "open_external_url",
            "unlock_private_vault",
            "read_private_state",
            "write_private_state",
            "lock_private_vault",
            "native_transport_token",
        ]),
    ))
    .expect("failed to build Takt")
}
