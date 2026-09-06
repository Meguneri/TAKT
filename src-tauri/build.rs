fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "set_unread_badge",
            "native_notification_permission",
            "request_native_notification_permission",
            "show_native_notification",
            "open_external_url",
            "unlock_private_vault",
            "lock_private_vault",
            "initialize_private_mls",
            "private_mls_identity",
            "private_mls_public_bundle",
            "private_mls_create_group",
            "private_mls_add_member",
            "private_mls_join_group",
            "private_mls_encrypt",
            "private_mls_process",
            "private_mls_acknowledge",
            "private_relay_create_mailbox",
            "private_relay_put",
            "private_relay_get",
            "private_relay_delete",
            "native_transport_token",
        ]),
    ))
    .expect("failed to build Takt")
}
