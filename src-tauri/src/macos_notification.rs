#[cfg(target_os = "macos")]
use std::{
    ffi::{c_char, c_void},
    path::Path,
    sync::OnceLock,
};

#[cfg(target_os = "macos")]
const TAKT_BUNDLE_IDENTIFIER: &str = "chat.meguneri.takt";

// The desktop notification plugin unconditionally returns Granted on macOS.
// Query the application's actual Notification Center authorization instead.
pub fn permission(interactive: bool) -> Result<String, String> {
    unsafe extern "C" {
        fn takt_notification_permission(interactive: i32) -> i32;
    }
    // SAFETY: the Objective-C bridge takes and returns only a scalar. Its
    // completion blocks own their state even when the worker times out.
    permission_label(unsafe { takt_notification_permission(i32::from(interactive)) })
}

fn permission_label(status: i32) -> Result<String, String> {
    match status {
        0 => Ok("default".into()),
        1 => Ok("granted".into()),
        2 => Ok("denied".into()),
        _ => Err("Не удалось проверить разрешение на уведомления в macOS".into()),
    }
}

/// mac-notification-sys otherwise asks AppleScript for an application literally
/// named `use_default`, which opens macOS' "Choose Application" dialog. Bind the
/// legacy notification center to the installed Takt bundle before first use.
#[cfg(target_os = "macos")]
fn configure_application() {
    static CONFIGURED: OnceLock<()> = OnceLock::new();
    CONFIGURED.get_or_init(|| {
        // A sandboxed test process may not be visible to LaunchServices, while
        // the installed app is. Even if registration is unavailable, making
        // this explicit attempt consumes the library's one-time initializer
        // and prevents its AppleScript lookup for literal `use_default`.
        let _ = mac_notification_sys::set_application(TAKT_BUNDLE_IDENTIFIER);
    });
}

#[cfg(target_os = "macos")]
#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn class_getInstanceMethod(class: *mut c_void, selector: *mut c_void) -> *mut c_void;
    fn class_addMethod(
        class: *mut c_void,
        selector: *mut c_void,
        implementation: *const c_void,
        types: *const c_char,
    ) -> bool;
}

#[cfg(target_os = "macos")]
unsafe extern "C" fn should_present_notification(
    _delegate: *mut c_void,
    _selector: *mut c_void,
    _center: *mut c_void,
    _notification: *mut c_void,
) -> bool {
    true
}

/// notify-rust's NSUserNotification delegate does not implement the foreground
/// presentation callback. macOS therefore accepts the request but suppresses
/// its banner while Takt is active, which makes the manual delivery test look
/// broken. Add only that missing delegate method; delivery and click handling
/// remain owned by the notification plugin.
#[cfg(target_os = "macos")]
pub fn enable_foreground_presentation() -> Result<(), String> {
    configure_application();
    static RESULT: OnceLock<Result<(), String>> = OnceLock::new();
    RESULT
        .get_or_init(|| unsafe {
            let class = objc_getClass(b"NotificationCenterDelegate\0".as_ptr().cast());
            if class.is_null() {
                return Err("macOS notification delegate is unavailable".into());
            }
            let selector = sel_registerName(
                b"userNotificationCenter:shouldPresentNotification:\0"
                    .as_ptr()
                    .cast(),
            );
            if selector.is_null() {
                return Err("macOS foreground notification selector is unavailable".into());
            }
            if !class_getInstanceMethod(class, selector).is_null() {
                return Ok(());
            }
            let implementation = should_present_notification as *const () as *const c_void;
            if !class_addMethod(
                class,
                selector,
                implementation,
                b"B@:@@\0".as_ptr().cast(),
            ) {
                return Err("macOS foreground notification callback could not be installed".into());
            }
            Ok(())
        })
        .clone()
}

/// Modern macOS can ignore NSUserNotification's private `_identityImage` and
/// retain the app icon. Also attach the badged portrait through the supported
/// content-image API so the sender remains visible even on those versions.
/// The compact left-hand identity needs Apple's communication-notification
/// capability; it must not be claimed until that path is signed and verified.
#[cfg(target_os = "macos")]
pub fn show_with_sender_avatar(title: &str, body: &str, avatar: &Path) -> Result<(), String> {
    let avatar = avatar
        .to_str()
        .ok_or_else(|| "macOS notification avatar path is invalid".to_string())?;
    let mut notification = mac_notification_sys::Notification::new();
    notification
        .title(title)
        .message(body)
        .app_icon(avatar)
        .content_image(avatar)
        .asynchronous(true);
    notification.send().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt, path::Path};

    #[test]
    fn permission_requires_a_positive_system_result() {
        assert_eq!(super::permission_label(0).unwrap(), "default");
        assert_eq!(super::permission_label(1).unwrap(), "granted");
        assert_eq!(super::permission_label(2).unwrap(), "denied");
        assert!(super::permission_label(-1).is_err());
    }

    #[test]
    fn notification_delegate_can_present_while_takt_is_foreground() {
        super::enable_foreground_presentation().unwrap();
    }


    #[test]
    fn invalid_avatar_path_is_rejected_before_delivery() {
        let invalid = Path::new(OsStr::from_bytes(b"portrait-\xff-badge.png"));
        assert!(super::show_with_sender_avatar("Sender", "Message", invalid).is_err());
    }
}
