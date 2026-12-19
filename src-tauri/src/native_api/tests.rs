use super::protocol::{
    request_timeout, FORWARDED_REQUEST_HEADERS, OPAQUE_WEBVIEW_ORIGIN, TOKEN_HEADER, TOKEN_QUERY,
};
use super::*;
use reqwest::{cookie::CookieStore as ReqwestCookieStore, Method, Url};
#[cfg(windows)]
use std::fs::OpenOptions;
use std::{
    fs::{self, File},
    io::{BufReader, Read, Write},
    sync::atomic::Ordering,
};
use tauri::http::Request;

// Windows cannot remove a cache directory while the startup worker enumerates it.
// Join only at a simulated process exit or fixture teardown, never during startup.
fn finish_startup_prune(api: &NativeApi) {
    let worker = api.startup_prune.lock().unwrap().take().unwrap();
    worker.join().expect("finish media pruning");
}

#[test]
fn realtime_transport_is_bounded_without_shortening_other_requests() {
    assert_eq!(
        request_timeout(&Method::GET, "/api/events"),
        Some(Duration::from_secs(32))
    );
    for path in [
        "/api/state",
        "/api/session",
        "/api/version",
        "/api/chats/42/messages",
    ] {
        assert_eq!(
            request_timeout(&Method::GET, path),
            Some(Duration::from_secs(20)),
            "{path} must not retain a suspended request for five minutes"
        );
        assert_eq!(request_timeout(&Method::POST, path), None);
    }
    for path in [
        "/api/attachments/42",
        "/api/users/7/avatar",
        "/api/chats/42/attachments",
        "/api/chats/42/messages/download",
    ] {
        assert_eq!(
            request_timeout(&Method::GET, path),
            None,
            "media and unrelated APIs preserve their existing deadline"
        );
    }
    assert_eq!(request_timeout(&Method::POST, "/api/events"), None);
    assert!(cancellable_sync_read(
        "GET",
        "/api/chats/42/messages?after=7"
    ));
    assert!(!cancellable_sync_read("POST", "/api/chats/42/messages"));
    assert!(!cancellable_sync_read(
        "GET",
        "/api/attachments/42?__takt_native_complete=1"
    ));
}

#[test]
fn cancellable_reads_reuse_token_and_origin_validation_without_media_or_mutation_access() {
    let api = NativeApi::new().unwrap();
    for (method, path, origin, token, expected) in [
        (
            "GET",
            "/api/state",
            "https://tauri.localhost",
            "invalid".to_owned(),
            StatusCode::UNAUTHORIZED,
        ),
        (
            "GET",
            "/api/state",
            "https://untrusted.example",
            api.token(),
            StatusCode::FORBIDDEN,
        ),
        (
            "GET",
            "/private",
            "https://tauri.localhost",
            api.token(),
            StatusCode::NOT_FOUND,
        ),
        (
            "GET",
            "/api/attachments/42",
            "https://tauri.localhost",
            api.token(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "POST",
            "/api/state",
            "https://tauri.localhost",
            api.token(),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let request = Request::builder()
            .method(method)
            .uri(format!("https://takt-api.localhost{path}"))
            .header("origin", origin)
            .header(TOKEN_HEADER, token)
            .body(Vec::new())
            .unwrap();
        let response = tauri::async_runtime::block_on(api.handle_sync_read(request));
        assert_eq!(response.status(), expected, "{method} {path}");
    }
}

#[test]
fn synchronization_and_upload_clients_share_and_persist_the_same_session() {
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let target = Url::parse(&origin).unwrap();
    let server = std::thread::spawn(move || {
        let mut captured = Vec::new();
        for index in 0..2 {
            let (mut connection, _) = listener.accept().unwrap();
            connection
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = Vec::new();
            let mut byte = [0];
            while !headers.ends_with(b"\r\n\r\n") {
                assert_eq!(connection.read(&mut byte).unwrap(), 1);
                headers.push(byte[0]);
            }
            captured.push(String::from_utf8(headers).unwrap().to_ascii_lowercase());
            let cookie = if index == 0 {
                "Set-Cookie: session=renewed; Path=/; HttpOnly\r\n"
            } else {
                ""
            };
            connection.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Type: application/json\r\nConnection: close\r\n{cookie}\r\n{{}}").as_bytes()).unwrap();
        }
        captured
    });
    let directory = tempfile::tempdir().unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(directory.path()).unwrap();
    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![
            reqwest_cookie_store::RawCookie::parse("session=original; Path=/; HttpOnly")
                .unwrap()
                .into_owned(),
        ]
        .into_iter(),
        &target,
    );
    let request = Request::builder()
        .uri("https://takt-api.localhost/api/state")
        .header("origin", "https://tauri.localhost")
        .header(TOKEN_HEADER, api.token())
        .header("x-takt-device-id", "test-device")
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        tauri::async_runtime::block_on(api.handle_test_sync_read(request, &origin)).status(),
        StatusCode::OK
    );
    assert_eq!(
        api.client.get(&origin).send().unwrap().status(),
        StatusCode::OK
    );
    let captured = server.join().unwrap();
    assert!(captured[0].contains("cookie: session=original"));
    assert!(captured[1].contains("cookie: session=renewed"));
    assert!(captured[0].contains("x-takt-device-id: test-device"));
    assert!(
        !captured[0].contains(TOKEN_HEADER),
        "the per-launch token never leaves the native process"
    );
    let restored = NativeApi::new().unwrap();
    restored.configure_storage(directory.path()).unwrap();
    assert_eq!(
        ReqwestCookieStore::cookies(restored.cookie_jar.as_ref(), &target)
            .unwrap()
            .to_str()
            .unwrap(),
        "session=renewed"
    );
}

#[test]
fn restart_restores_session_cookie_but_rotates_process_transport_token() {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).unwrap();
    let directory = std::env::temp_dir().join(format!(
        "takt-session-test-{}",
        URL_SAFE_NO_PAD.encode(random)
    ));
    let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
    let original = NativeApi::new().unwrap();
    original.configure_storage(&directory).unwrap();
    original.cookie_jar.lock().unwrap().store_response_cookies(
        vec![reqwest_cookie_store::RawCookie::parse(
            "session=account.csrf.signature; Path=/; HttpOnly; Secure",
        )
        .unwrap()
        .into_owned()]
        .into_iter(),
        &target,
    );
    original.persist_cookies().unwrap();
    let scope = original.download_scope();
    let token = original.token();
    finish_startup_prune(&original);
    drop(original);
    let restored = NativeApi::new().unwrap();
    restored.configure_storage(&directory).unwrap();
    assert_eq!(restored.download_scope(), scope);
    assert_eq!(
        ReqwestCookieStore::cookies(restored.cookie_jar.as_ref(), &target)
            .unwrap()
            .to_str()
            .unwrap(),
        "session=account.csrf.signature"
    );
    assert_ne!(restored.token(), token);
    restored.cookie_jar.lock().unwrap().clear();
    restored.persist_cookies().unwrap();
    finish_startup_prune(&restored);
    drop(restored);
    let logged_out = NativeApi::new().unwrap();
    logged_out.configure_storage(&directory).unwrap();
    assert!(logged_out.download_scope().is_none());
    finish_startup_prune(&logged_out);
    drop(logged_out);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn downloads_follow_the_authenticated_session_without_cancelling_cookie_renewals() {
    let api = NativeApi::new().unwrap();
    let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
    assert!(api.download_scope().is_none());
    let set_cookie = |value: &str| {
        api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse(format!(
                "session={value}; Path=/; HttpOnly; Secure"
            ))
            .unwrap()
            .into_owned()]
            .into_iter(),
            &target,
        )
    };
    set_cookie("payload.timestamp.signature");
    let scope = api.download_scope();
    assert!(scope.is_some());
    set_cookie("payload.renewed.newsignature");
    assert_eq!(api.download_scope(), scope);
    set_cookie("another-user.timestamp.signature");
    assert_ne!(api.download_scope(), scope);
    api.cookie_jar.lock().unwrap().clear();
    assert!(api.download_scope().is_none());
    // Invalid identifiers never reach the network, even with a stored session.
    assert!(api.download_response(0).is_err());
    assert!(api.download_response(u64::MAX).is_err());
}

fn request(uri: &str, origin: Option<&str>, token: Option<&str>) -> Request<Vec<u8>> {
    let mut builder = Request::builder().uri(uri);
    if let Some(origin) = origin {
        builder = builder.header("origin", origin);
    }
    if let Some(token) = token {
        builder = builder.header(TOKEN_HEADER, token);
    }
    builder.body(Vec::new()).unwrap()
}

#[test]
fn rejects_remote_origins_before_network_access() {
    let api = NativeApi::new().unwrap();
    let response = api.handle(request(
        "https://takt-api.localhost/api/session",
        Some("https://151.243.181.177"),
        Some(&api.token),
    ));
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[test]
fn rejects_missing_or_wrong_launch_token_before_network_access() {
    let api = NativeApi::new().unwrap();
    for token in [None, Some("wrong-token")] {
        let response = api.handle(request(
            "https://takt-api.localhost/api/session",
            Some("https://tauri.localhost"),
            token,
        ));
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
}

#[test]
fn preflight_is_available_only_to_the_bundled_origin() {
    let api = NativeApi::new().unwrap();
    for (origin, expected) in [
        ("https://tauri.localhost", StatusCode::NO_CONTENT),
        ("https://151.243.181.177", StatusCode::FORBIDDEN),
    ] {
        let response = api.handle(
            Request::builder()
                .method("OPTIONS")
                .uri("https://takt-api.localhost/api/session")
                .header("origin", origin)
                .body(Vec::new())
                .unwrap(),
        );
        assert_eq!(response.status(), expected);
        if expected == StatusCode::NO_CONTENT {
            assert!(response
                .headers()
                .get("access-control-allow-headers")
                .unwrap()
                .to_str()
                .unwrap()
                .contains("X-Takt-Features"));
            assert!(FORWARDED_REQUEST_HEADERS.contains(&"x-takt-features"));
        }
    }
}

#[test]
fn macos_opaque_origin_gets_cors_but_still_requires_the_launch_token() {
    let api = NativeApi::new().unwrap();
    let preflight = api.handle(
        Request::builder()
            .method(Method::OPTIONS)
            .uri("takt-api://localhost/api/session")
            .header("origin", OPAQUE_WEBVIEW_ORIGIN)
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        preflight
            .headers()
            .get("access-control-allow-origin")
            .unwrap(),
        OPAQUE_WEBVIEW_ORIGIN
    );

    let denied = api.handle(request(
        "takt-api://localhost/api/session",
        Some(OPAQUE_WEBVIEW_ORIGIN),
        Some("wrong-token"),
    ));
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        denied.headers().get("access-control-allow-origin").unwrap(),
        OPAQUE_WEBVIEW_ORIGIN
    );
}

#[test]
fn a_webkit_origin_variant_requires_the_query_launch_token() {
    let api = NativeApi::new().unwrap();
    let unknown_origin = "takt-webview://localhost";
    let denied = api.handle(
        Request::builder()
            .method(Method::OPTIONS)
            .uri("takt-api://localhost/api/session")
            .header("origin", unknown_origin)
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    let allowed = api.handle(
        Request::builder()
            .method(Method::OPTIONS)
            .uri(format!(
                "takt-api://localhost/api/session?{TOKEN_QUERY}={}",
                api.token
            ))
            .header("origin", unknown_origin)
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(allowed.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        allowed
            .headers()
            .get("access-control-allow-origin")
            .unwrap(),
        unknown_origin
    );
}

#[test]
fn query_token_survives_missing_origin_and_header() {
    let api = NativeApi::new().unwrap();
    let incoming = Request::builder()
        .uri(format!(
            "takt-api://localhost/api/session?{TOKEN_QUERY}={}",
            api.token
        ))
        .body(Vec::new())
        .unwrap();
    let authorized = api.authorize(&incoming, 0, false).unwrap();
    assert_eq!(authorized.target.path(), "/api/session");
    assert!(authorized.origin.is_none());
    assert!(!authorized.target.as_str().contains(&api.token));
}

#[test]
fn launch_token_is_removed_before_the_upstream_request() {
    let api = NativeApi::new().unwrap();
    let uri = format!("https://takt-api.localhost/api/attachments/7?download=1&__takt_native_token={}&__takt_native_complete=1",api.token);
    let incoming = request(&uri, None, None);
    let routed = api.authorize(&incoming, 0, false).unwrap();
    assert!(routed.complete_media);
    let upstream = routed.target;
    assert_eq!(
        upstream.as_str(),
        "https://151.243.181.177/api/attachments/7?download=1"
    );
    assert!(!upstream.as_str().contains(&api.token));
    let invalid = request(
        "https://takt-api.localhost/admin",
        Some("https://tauri.localhost"),
        Some(&api.token),
    );
    assert_eq!(
        api.authorize(&invalid, 0, false).unwrap_err().status(),
        StatusCode::NOT_FOUND
    );
}

#[test]
fn resource_cache_survives_session_renewal_and_remains_account_scoped() {
    let api = NativeApi::new().unwrap();
    let target = Url::parse("https://151.243.181.177/api/attachments/7").unwrap();
    let request = Request::builder()
        .uri("takt-api://localhost/api/attachments/7")
        .body(Vec::new())
        .unwrap();
    let set_cookie = |value: &str| {
        api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse(format!(
                "session={value}; Path=/; Secure"
            ))
            .unwrap()
            .into_owned()]
            .into_iter(),
            &target,
        )
    };
    set_cookie("account-and-csrf.dGltZTE.c2lnbmF0dXJlMQ");
    let first = api
        .resource_cache_key(&request, &target, &Method::GET)
        .unwrap();
    set_cookie("account-and-csrf.dGltZTI.c2lnbmF0dXJlMg");
    let renewed = api
        .resource_cache_key(&request, &target, &Method::GET)
        .unwrap();
    assert_eq!(
        first, renewed,
        "renewing expiry must retain the cached file and encryption key"
    );
    set_cookie("different-account.dGltZTI.c2lnbmF0dXJlMg");
    assert_ne!(
        first,
        api.resource_cache_key(&request, &target, &Method::GET)
            .unwrap()
    );
}

#[test]
fn image_cache_is_bounded_and_scoped_to_the_authenticated_session() {
    let api = NativeApi::new().unwrap();
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let directory = std::env::temp_dir().join(format!(
        "takt-native-media-cache-test-{}",
        URL_SAFE_NO_PAD.encode(random)
    ));
    api.configure_storage(&directory).unwrap();
    let target = Url::parse("https://151.243.181.177/api/attachments/7").unwrap();
    let incoming = Request::builder()
        .method(Method::GET)
        .uri("takt-api://localhost/api/attachments/7")
        .body(Vec::new())
        .unwrap();
    assert!(api
        .resource_cache_key(&incoming, &target, &Method::GET)
        .is_none());

    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![reqwest_cookie_store::RawCookie::parse(
            "session=first-session; Path=/; HttpOnly; Secure",
        )
        .unwrap()
        .into_owned()]
        .into_iter(),
        &target,
    );
    let first_key = api
        .resource_cache_key(&incoming, &target, &Method::GET)
        .unwrap();
    let private_resource = CachedResource {
        status: StatusCode::OK,
        headers: vec![("content-type".to_owned(), b"image/png".to_vec())],
        body: Arc::new(b"private-image".to_vec()),
        expires_at: SystemTime::now() + Duration::from_secs(3600),
    };
    api.cache_resource(first_key.id.clone(), private_resource.clone());
    api.store_disk_resource(&first_key, &private_resource);
    assert_eq!(
        api.cached_resource(&first_key.id).unwrap().body.as_slice(),
        b"private-image"
    );
    assert_eq!(
        api.load_disk_resource(&first_key).unwrap().body.as_slice(),
        b"private-image"
    );
    assert!(Arc::ptr_eq(
        &private_resource.body,
        &api.cached_resource(&first_key.id).unwrap().body
    ));
    api.persist_cookies().unwrap();
    let restarted = NativeApi::new().unwrap();
    restarted.configure_storage(&directory).unwrap();
    assert_eq!(
        first_key,
        restarted
            .resource_cache_key(&incoming, &target, &Method::GET)
            .unwrap()
    );
    assert_eq!(
        restarted
            .load_disk_resource(&first_key)
            .unwrap()
            .body
            .as_slice(),
        b"private-image"
    );
    let encrypted = fs::read(api.resource_cache_file(&first_key).unwrap()).unwrap();
    assert!(!encrypted
        .windows(b"private-image".len())
        .any(|value| value == b"private-image"));
    let old_generation = api.cache_generation.load(Ordering::Acquire);
    api.clear_resource_cache();
    assert!(api.cached_resource(&first_key.id).is_none());
    assert_eq!(
        first_key,
        api.resource_cache_key(&incoming, &target, &Method::GET)
            .unwrap(),
        "clearing cached media must preserve authentication"
    );
    api.store_disk_resource_at_generation(&first_key, &private_resource, old_generation);
    assert!(
        api.load_disk_resource(&first_key).is_none(),
        "logout invalidates queued disk writes"
    );
    let disk_guard = api.disk_cache_lock.lock().unwrap();
    api.queue_disk_resource(
        first_key.clone(),
        private_resource.clone(),
        api.cache_generation.load(Ordering::Acquire),
    );
    // Enqueuing completes while the disk writer is blocked.
    drop(disk_guard);
    for _ in 0..200 {
        if api.resource_cache_file(&first_key).unwrap().exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        api.load_disk_resource(&first_key).unwrap().body.as_slice(),
        b"private-image"
    );
    let mut expired = private_resource.clone();
    expired.expires_at = SystemTime::UNIX_EPOCH;
    api.cache_resource("expired".into(), expired);
    assert!(api.cached_resource("expired").is_none());
    let ranged = Request::builder()
        .method(Method::GET)
        .uri("takt-api://localhost/api/attachments/7")
        .header("range", "bytes=0-1023")
        .body(Vec::new())
        .unwrap();
    let ranged_key = api
        .resource_cache_key(&ranged, &target, &Method::GET)
        .unwrap();
    assert_ne!(first_key.id, ranged_key.id);

    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![reqwest_cookie_store::RawCookie::parse(
            "session=second-session; Path=/; HttpOnly; Secure",
        )
        .unwrap()
        .into_owned()]
        .into_iter(),
        &target,
    );
    let second_key = api
        .resource_cache_key(&incoming, &target, &Method::GET)
        .unwrap();
    assert_ne!(first_key.id, second_key.id);
    assert!(api.cached_resource(&second_key.id).is_none());
    assert!(api.load_disk_resource(&second_key).is_none());

    for index in 0..=MAX_RESOURCE_CACHE_ENTRIES {
        api.cache_resource(
            format!("bounded-{index}"),
            CachedResource {
                status: StatusCode::OK,
                headers: Vec::new(),
                body: Arc::new(vec![index as u8]),
                expires_at: SystemTime::now() + Duration::from_secs(3600),
            },
        );
    }
    let cache = api.resource_cache.lock().unwrap();
    assert!(cache.entries.len() <= MAX_RESOURCE_CACHE_ENTRIES);
    assert!(cache.bytes <= MAX_RESOURCE_CACHE_BYTES);
    drop(cache);

    for blocked in [
        "https://151.243.181.177/api/state",
        "https://151.243.181.177/api/attachments/7?download=1",
    ] {
        assert!(api
            .resource_cache_key(&incoming, &Url::parse(blocked).unwrap(), &Method::GET,)
            .is_none());
    }
    finish_startup_prune(&api);
    finish_startup_prune(&restarted);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn startup_prunes_an_existing_phone_media_cache_to_the_current_bound() {
    assert_eq!(MAX_RESOURCE_CACHE_BYTES, 32 * 1024 * 1024);
    assert_eq!(MAX_DISK_RESOURCE_CACHE_BYTES, 128 * 1024 * 1024);
    assert_eq!(MAX_DISK_RESOURCE_CACHE_ENTRIES, 512);
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let directory = std::env::temp_dir().join(format!(
        "takt-native-media-prune-test-{}",
        URL_SAFE_NO_PAD.encode(random)
    ));
    let cache = directory.join("media-cache");
    fs::create_dir_all(&cache).unwrap();
    let stale = cache.join("stale.bin");
    fs::write(&stale, b"stale").unwrap();
    File::options()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_times(
            fs::FileTimes::new().set_modified(
                SystemTime::now() - MAX_DISK_RESOURCE_CACHE_AGE - Duration::from_secs(1),
            ),
        )
        .unwrap();
    for index in 0..=MAX_DISK_RESOURCE_CACHE_ENTRIES {
        fs::write(cache.join(format!("{index:03}.bin")), [index as u8]).unwrap();
    }
    let api = NativeApi::new().unwrap();
    api.configure_storage(&directory).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while std::time::Instant::now() < deadline
        && (stale.exists()
            || fs::read_dir(&cache).unwrap().count() > MAX_DISK_RESOURCE_CACHE_ENTRIES)
    {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!stale.exists());
    assert!(fs::read_dir(&cache).unwrap().count() <= MAX_DISK_RESOURCE_CACHE_ENTRIES);
    finish_startup_prune(&api);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn media_ranges_are_bounded_without_changing_explicit_ranges_or_downloads() {
    let target = Url::parse("https://151.243.181.177/api/attachments/7").unwrap();
    let request = |range| {
        Request::builder()
            .header("range", range)
            .body(Vec::new())
            .unwrap()
    };
    assert_eq!(
        NativeApi::bounded_media_range(&request("bytes=0-"), &target, false).as_deref(),
        Some("bytes=0-2097151")
    );
    assert_eq!(
        NativeApi::bounded_media_range(&request("bytes=4194304-"), &target, false).as_deref(),
        Some("bytes=4194304-6291455")
    );
    for range in [
        "bytes=0-1023",
        "bytes=-512",
        "bytes=0-1,4-5",
        "bytes=18446744073709551615-",
    ] {
        assert!(NativeApi::bounded_media_range(&request(range), &target, false).is_none());
    }
    let download = Url::parse("https://151.243.181.177/api/attachments/7?download=1").unwrap();
    assert!(NativeApi::bounded_media_range(&request("bytes=0-"), &download, false).is_none());
    let playback = Url::parse("https://151.243.181.177/api/attachments/7?playback=1").unwrap();
    let initial = Request::builder().body(Vec::new()).unwrap();
    assert_eq!(
        NativeApi::bounded_media_range(&initial, &playback, false).as_deref(),
        Some("bytes=0-2097151")
    );
    assert!(NativeApi::bounded_media_range(&initial, &playback, true).is_none());
    for mode in ["original", "compat", "full"] {
        let video = Url::parse(&format!(
            "https://151.243.181.177/api/attachments/7?playback={mode}"
        ))
        .unwrap();
        assert_eq!(
            NativeApi::bounded_media_range(&initial, &video, false).as_deref(),
            Some("bytes=0-2097151")
        );
        assert!(NativeApi::bounded_media_range(&initial, &video, true).is_none());
    }
    assert_eq!(
        NativeApi::resource_max_age(&[("cache-control".into(), b"private, max-age=60".to_vec())]),
        60
    );
    assert_eq!(
        NativeApi::resource_max_age(&[("cache-control".into(), b"no-store".to_vec())]),
        0
    );
}

#[test]
fn private_previews_survive_an_overnight_restart_but_respect_server_expiry() {
    let directory = tempfile::tempdir().unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(directory.path()).unwrap();
    let identity = ResourceCacheIdentity {
        id: "overnight-preview".into(),
        encryption_key: [9; 32],
    };
    let resource = CachedResource {
        status: StatusCode::OK,
        headers: vec![("cache-control".into(), b"private, max-age=86400".to_vec())],
        body: Arc::new(b"private-preview".to_vec()),
        expires_at: SystemTime::now() + Duration::from_secs(86400),
    };
    api.store_disk_resource(&identity, &resource);
    let path = api.resource_cache_file(&identity).unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(
            std::fs::FileTimes::new()
                .set_modified(SystemTime::now() - Duration::from_secs(12 * 3600)),
        )
        .unwrap();
    let _ = NativeApi::prune_disk_resources(path.parent().unwrap());
    let restarted = NativeApi::new().unwrap();
    restarted.configure_storage(directory.path()).unwrap();
    assert_eq!(
        restarted
            .load_disk_resource(&identity)
            .unwrap()
            .body
            .as_slice(),
        b"private-preview"
    );
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(
            std::fs::FileTimes::new()
                .set_modified(SystemTime::now() - Duration::from_secs(25 * 3600)),
        )
        .unwrap();
    assert!(restarted.load_disk_resource(&identity).is_none());
    assert_eq!(
        NativeApi::resource_max_age(&[("cache-control".into(), b"private, max-age=60".to_vec())]),
        60
    );
    assert_eq!(
        NativeApi::resource_max_age(&[(
            "cache-control".into(),
            b"no-store, max-age=86400".to_vec()
        )]),
        0
    );
    assert_eq!(
        NativeApi::resource_max_age(&[("cache-control".into(), b"max-age=999999999".to_vec())]),
        86400
    );
}

#[test]
fn recovers_legacy_interrupted_rotation_without_resurrecting_logged_out_session() {
    let directory = tempfile::tempdir().unwrap();
    let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(directory.path()).unwrap();
    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![
            reqwest_cookie_store::RawCookie::parse("session=saved; Path=/; Secure")
                .unwrap()
                .into_owned(),
        ]
        .into_iter(),
        &target,
    );
    api.persist_cookies().unwrap();
    let main = directory.path().join("native-session-cookies.json");
    let next = main.with_extension("json.next");
    fs::rename(&main, &next).unwrap(); // old implementation's crash window
    let recovered = NativeApi::new().unwrap();
    recovered.configure_storage(directory.path()).unwrap();
    assert!(ReqwestCookieStore::cookies(recovered.cookie_jar.as_ref(), &target).is_some());
    recovered.cookie_jar.lock().unwrap().clear();
    recovered.persist_cookies().unwrap(); // stale recovery file still exists
    let logged_out = NativeApi::new().unwrap();
    logged_out.configure_storage(directory.path()).unwrap();
    assert!(ReqwestCookieStore::cookies(logged_out.cookie_jar.as_ref(), &target).is_none());
}

#[cfg(windows)]
#[test]
fn failed_atomic_replace_keeps_the_previous_session_snapshot() {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(directory.path()).unwrap();
    let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![
            reqwest_cookie_store::RawCookie::parse("session=previous; Path=/; Secure")
                .unwrap()
                .into_owned(),
        ]
        .into_iter(),
        &target,
    );
    api.persist_cookies().unwrap();
    let path = directory.path().join("native-session-cookies.json");
    let before = fs::read(&path).unwrap();
    let held = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    api.cookie_jar.lock().unwrap().clear();
    assert!(api.persist_cookies().is_err()); // inject a sharing violation at commit
    drop(held);
    assert_eq!(fs::read(&path).unwrap(), before);
    let restored = NativeApi::new().unwrap();
    restored.configure_storage(directory.path()).unwrap();
    assert!(ReqwestCookieStore::cookies(restored.cookie_jar.as_ref(), &target).is_some());
}

#[test]
fn visible_preview_burst_is_persisted_without_blocking_network_responses() {
    let directory = tempfile::tempdir().unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(directory.path()).unwrap();
    let identities: Vec<_> = (0..16)
        .map(|index| ResourceCacheIdentity {
            id: format!("visible-preview-{index}"),
            encryption_key: [7; 32],
        })
        .collect();
    let resource = CachedResource {
        status: StatusCode::OK,
        headers: vec![("cache-control".into(), b"private, max-age=86400".to_vec())],
        body: Arc::new(vec![42; 1024]),
        expires_at: SystemTime::now() + Duration::from_secs(86400),
    };
    let disk = api.disk_cache_lock.lock().unwrap();
    for identity in &identities {
        api.queue_disk_resource(
            identity.clone(),
            resource.clone(),
            api.cache_generation.load(Ordering::Acquire),
        );
    }
    drop(disk);
    for _ in 0..1000 {
        if identities
            .iter()
            .all(|key| api.load_disk_resource(key).is_some())
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    for identity in &identities {
        assert_eq!(
            api.load_disk_resource(identity).unwrap().body.as_slice(),
            resource.body.as_slice()
        );
    }
}

#[test]
fn authenticated_session_survives_a_native_client_restart() {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let directory = std::env::temp_dir().join(format!(
        "takt-native-session-test-{}",
        URL_SAFE_NO_PAD.encode(random)
    ));
    let upstream = Url::parse(PRODUCTION_ORIGIN).unwrap();
    let first = NativeApi::new().unwrap();
    first.configure_storage(&directory).unwrap();
    first.cookie_jar.lock().unwrap().store_response_cookies(
        vec![reqwest_cookie_store::RawCookie::parse(
            "session=private-session; Path=/; HttpOnly; Secure",
        )
        .unwrap()
        .into_owned()]
        .into_iter(),
        &upstream,
    );
    first.persist_cookies().unwrap();
    finish_startup_prune(&first);
    drop(first);

    let second = NativeApi::new().unwrap();
    second.configure_storage(&directory).unwrap();
    let values = second
        .cookie_jar
        .lock()
        .unwrap()
        .get_request_values(&upstream)
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect::<Vec<_>>();
    assert_eq!(
        values,
        vec![("session".to_owned(), "private-session".to_owned())]
    );
    finish_startup_prune(&second);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn concurrent_session_updates_share_one_atomic_writer() {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let directory = std::env::temp_dir().join(format!(
        "takt-native-session-race-test-{}",
        URL_SAFE_NO_PAD.encode(random)
    ));
    let upstream = Url::parse(PRODUCTION_ORIGIN).unwrap();
    let api = NativeApi::new().unwrap();
    api.configure_storage(&directory).unwrap();
    api.cookie_jar.lock().unwrap().store_response_cookies(
        vec![reqwest_cookie_store::RawCookie::parse(
            "session=concurrent-session; Path=/; HttpOnly; Secure",
        )
        .unwrap()
        .into_owned()]
        .into_iter(),
        &upstream,
    );

    let workers = 12;
    let barrier = Arc::new(std::sync::Barrier::new(workers));
    let handles = (0..workers)
        .map(|_| {
            let api = api.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                api.persist_cookies()
            })
        })
        .collect::<Vec<_>>();
    for handle in handles {
        handle.join().unwrap().unwrap();
    }

    let snapshot = File::open(directory.join("native-session-cookies.json")).unwrap();
    let restored = cookie_store::serde::json::load_all(BufReader::new(snapshot)).unwrap();
    let values = restored
        .get_request_values(&upstream)
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect::<Vec<_>>();
    assert_eq!(
        values,
        vec![("session".to_owned(), "concurrent-session".to_owned())]
    );
    finish_startup_prune(&api);
    fs::remove_dir_all(directory).unwrap();
}
