//! Real WKWebView regression, isolated localhost fixture; never launches Takt.
#[cfg(target_os = "macos")]
#[path = "../src/macos_popup.rs"]
mod macos_popup;
#[cfg(target_os = "macos")]
#[path = "../src/pinterest_windows.rs"]
mod pinterest_windows;

#[cfg(target_os = "macos")]
fn main() {
    use std::{io::{Read, Write}, net::TcpListener, sync::{Arc, atomic::{AtomicU32, Ordering}}, time::{Duration, Instant}};
    use tauri::Manager;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stages = Arc::new(AtomicU32::new(0));
    let server_stages = stages.clone();
    std::thread::spawn(move || {
        while server_stages.load(Ordering::SeqCst) != 15 {
            if let Ok((mut stream, _)) = listener.accept() {
                stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut request = [0u8; 4096];
                let length = stream.read(&mut request).unwrap_or(0);
                let path = std::str::from_utf8(&request[..length]).unwrap_or("").split_whitespace().nth(1).unwrap_or("");
                println!("Local fixture: {path}");
                if let Some(stage) = path.strip_prefix("/stage/").and_then(|v| v.parse::<u32>().ok()).filter(|v| [1,2,4,8].contains(v)) {
                    server_stages.fetch_or(stage, Ordering::SeqCst);
                }
                let body = if path == "/" { r#"<!doctype html><script>
                  const report = n => fetch('/stage/'+n);
                  addEventListener('error', () => fetch('/fixture-script-error'));
                  document.cookie = 'fixture=isolated; SameSite=Lax; path=/';
                  let round = 0;
                  addEventListener('message', event => {
                    if (event.origin !== location.origin || event.data !== 'auth-ok') return;
                    if (!document.cookie.includes('auth=done') || !window.webkit.messageHandlers.ipc) return;
                    report(1 << round);
                    round++;
                    if (round < 3) setTimeout(openNext, 100);
                    else report(8);
                  });
                  function openNext() {
                    const popup = window.open(round === 1 ? 'about:blank' : '/popup', 'auth'+round);
                    if (round === 1 && popup) popup.location.href = '/popup';
                  }
                  setTimeout(openNext, 250);
                </script>"# } else if path == "/popup" { r#"<!doctype html><script>
                  if (window.opener && document.cookie.includes('fixture=isolated')) {
                    document.cookie='auth=done; SameSite=Lax; path=/';
                    window.opener.postMessage('auth-ok', location.origin);
                    // Stay open so the native section lifecycle can be audited.
                  }
                </script>"# } else { "ok" };
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            } else { std::thread::sleep(Duration::from_millis(10)); }
        }
    });
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = "chat.meguneri.takt.popup-regression".into();
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap();
    tauri::Builder::default().setup(move |app| {
        let handle = app.handle().clone();
        let count = Arc::new(AtomicU32::new(0));
        tauri::WebviewWindowBuilder::new(app, "popup-audit-parent", tauri::WebviewUrl::External(url))
            .visible(false).incognito(true)
            .on_page_load(|_, payload| println!("Fixture page: {:?}", payload.event()))
            .on_new_window(move |url, features| {
                println!("Fixture popup created");
                let parent_controller = unsafe {features.opener().webview.configuration().userContentController()};
                let store = unsafe {features.opener().target_configuration.websiteDataStore()};
                macos_popup::prepare(&features).unwrap();
                unsafe {
                    assert!(std::ptr::eq(&*parent_controller, &*features.opener().webview.configuration().userContentController()));
                    assert!(!std::ptr::eq(&*parent_controller, &*features.opener().target_configuration.userContentController()));
                    assert!(std::ptr::eq(&*store, &*features.opener().target_configuration.websiteDataStore()));
                }
                let label = format!("{}{}", pinterest_windows::PREFIX, count.fetch_add(1, Ordering::SeqCst));
                let window = tauri::WebviewWindowBuilder::new(&handle, label, tauri::WebviewUrl::External(url))
                    .window_features(features).visible(false).build().unwrap();
                tauri::webview::NewWindowResponse::Create {window}
            }).build()?;
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(45) {
                if stages.load(Ordering::SeqCst) == 15 {
                    let audit_handle = handle.clone();
                    handle.run_on_main_thread(move || {
                        assert_eq!(audit_handle.webview_windows().keys().filter(|label| label.starts_with(pinterest_windows::PREFIX)).count(), 3);
                        pinterest_windows::transition(&audit_handle, pinterest_windows::Visibility::Visible).unwrap();
                        assert!(pinterest_windows::current() == pinterest_windows::Visibility::Visible);
                        assert!(audit_handle.webview_windows().iter().filter(|(label,_)| label.starts_with(pinterest_windows::PREFIX)).all(|(_,window)| window.is_visible().unwrap()));
                        pinterest_windows::transition(&audit_handle, pinterest_windows::Visibility::Suspended).unwrap();
                        assert!(pinterest_windows::current() == pinterest_windows::Visibility::Suspended);
                        assert!(audit_handle.webview_windows().iter().filter(|(label,_)| label.starts_with(pinterest_windows::PREFIX)).all(|(_,window)| !window.is_visible().unwrap()));
                        pinterest_windows::transition(&audit_handle, pinterest_windows::Visibility::Left).unwrap();
                        assert!(pinterest_windows::current() == pinterest_windows::Visibility::Left);
                        // close() is dispatched; verify removal on the next turn.
                        let finish_handle = audit_handle.clone();
                        std::thread::spawn(move || {
                            for _ in 0..40 {
                                if !finish_handle.webview_windows().keys().any(|label| label.starts_with(pinterest_windows::PREFIX)) {
                                    println!("PASS: popup cookies/opener/handlers, suspend/restore and close-on-leave");
                                    finish_handle.exit(0); return;
                                }
                                std::thread::sleep(Duration::from_millis(50));
                            }
                            eprintln!("FAIL: orphaned Pinterest auth windows"); finish_handle.exit(1);
                        });
                    }).unwrap();
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            eprintln!("FAIL: popup regression timed out, stages={}", stages.load(Ordering::SeqCst));
            handle.exit(1);
        });
        Ok(())
    }).run(context).expect("popup regression runtime");
}

#[cfg(not(target_os = "macos"))]
fn main() { eprintln!("This WKWebView regression runs only on macOS"); std::process::exit(1); }
