fn main() {
    use base64::Engine as _;

    println!("cargo:rerun-if-env-changed=TAKT_UPDATER_PUBLIC_KEY");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    #[cfg(target_os = "macos")]
    if target_os == "macos" {
        println!("cargo:rerun-if-changed=src/macos_notification_permission.m");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        cc::Build::new()
            .file("src/macos_notification_permission.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("takt_macos_permission");
    }
    let release = std::env::var("PROFILE").is_ok_and(|profile| profile == "release");
    if release && matches!(target_os.as_str(), "windows" | "macos" | "linux") {
        let public_key = std::env::var("TAKT_UPDATER_PUBLIC_KEY").unwrap_or_default();
        if public_key.trim().is_empty() {
            panic!("release desktop builds require TAKT_UPDATER_PUBLIC_KEY");
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(public_key.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok());
        if !decoded.is_some_and(|key| key.starts_with("untrusted comment: minisign public key:")) {
            panic!("TAKT_UPDATER_PUBLIC_KEY must contain the Base64-encoded Minisign public key");
        }
    }
    // The proc macro writes include_bytes! inputs during rustc. Cargo then
    // sees them as newer than the compilation start on the next ABI build.
    let attributes = tauri_build::Attributes::new();
    let attributes = if target_os == "android" {
        attributes.codegen(tauri_build::CodegenContext::new())
    } else {
        attributes
    };
    tauri_build::try_build(attributes.app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "set_unread_badge",
            "native_notification_permission",
            "request_native_notification_permission",
            "play_native_notification_sound",
            "show_native_notification",
            "open_external_url",
            "begin_google_return",
            "native_window_control",
            "pinterest_open",
            "pinterest_control",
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
            "private_review_available",
            "private_review_command",
            "private_relay_create_mailbox",
            "private_relay_put",
            "private_relay_get",
            "private_relay_delete",
            "native_transport_token",
            "native_cache_stats",
            "native_download_attachment",
            "native_request_start",
            "native_request_chunk",
            "native_request_capabilities",
            "native_request_binary_chunk",
            "native_request_cancel",
            "desktop_update_check",
            "desktop_update_install",
        ]),
    ))
    .expect("failed to build Takt")
}
