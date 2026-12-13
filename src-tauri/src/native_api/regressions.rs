use super::*;
use reqwest::cookie::CookieStore as _;
use reqwest::{Method, Url};
use std::time::{Duration, Instant, SystemTime};
use tauri::http::{Request, StatusCode};

fn preview(bytes: usize) -> CachedResource {
    CachedResource {
        status: StatusCode::PARTIAL_CONTENT,
        headers: vec![
            ("content-type".into(), b"video/mp4".to_vec()),
            ("cache-control".into(), b"private, max-age=900".to_vec()),
            ("content-range".into(), b"bytes 0-1023/2048".to_vec()),
        ],
        body: Arc::new(vec![42; bytes]),
        expires_at: SystemTime::now() + Duration::from_secs(900),
    }
}

#[test]
fn in_flight_memory_write_cannot_repopulate_a_cleared_cache() {
    let api = NativeApi::new().unwrap();
    let generation = api
        .cache_generation
        .load(std::sync::atomic::Ordering::Acquire);
    api.clear_resource_cache();
    api.cache_resource_at_generation("stale".into(), preview(256), generation);
    assert_eq!(api.resource_cache_stats().memory_entries, 0);
    api.cache_resource("fresh".into(), preview(256));
    assert_eq!(api.resource_cache_stats().memory_bytes, 256);
}

#[test]
fn media_hit_preserves_bytes_range_and_cors_for_both_token_transports() {
    let api = NativeApi::new().unwrap();
    let path = "/api/attachments/42?playback=compat";
    let target = Url::parse(&format!("{PRODUCTION_ORIGIN}{path}")).unwrap();
    api.cookie_jar.set_cookies(
        &mut std::iter::once(&reqwest::header::HeaderValue::from_static(
            "session=account.timestamp.signature; Path=/; Secure",
        )),
        &target,
    );
    let uri = format!("takt-api://localhost{path}");
    let request = |url: &str| Request::builder().uri(url).header("range", "bytes=0-1023");
    let header = request(&uri)
        .header("origin", "https://tauri.localhost")
        .header("x-takt-native-token", &api.token)
        .body(Vec::new())
        .unwrap();
    let id = api
        .resource_cache_key(&header, &target, &Method::GET)
        .unwrap();
    api.cache_resource(id.id.clone(), preview(1024));
    let query = request(&format!("{uri}&__takt_native_token={}", api.token))
        .header("origin", "null")
        .body(Vec::new())
        .unwrap();
    for (incoming, origin) in [(header, "https://tauri.localhost"), (query, "null")] {
        let result = api.handle(incoming);
        assert_eq!(result.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(result.headers()["access-control-allow-origin"], origin);
        assert_eq!(result.headers()["content-range"], "bytes 0-1023/2048");
        assert_eq!(result.body().as_slice(), &[42; 1024]);
    }
    assert_eq!(api.resource_cache_stats().memory_bytes, 1024);
}

#[test]
fn conflicting_tokens_preserve_header_precedence_and_the_first_query_token() {
    let api = NativeApi::new().unwrap();
    let target = "takt-api://localhost/api/version";
    let conflicting = Request::builder()
        .uri(format!("{target}?__takt_native_token={}", api.token))
        .header("x-takt-native-token", "wrong")
        .body(Vec::new())
        .unwrap();
    let duplicate = Request::builder()
        .uri(format!(
            "{target}?__takt_native_token=wrong&__takt_native_token={}",
            api.token
        ))
        .body(Vec::new())
        .unwrap();
    for incoming in [conflicting, duplicate] {
        assert_eq!(api.handle(incoming).status(), StatusCode::UNAUTHORIZED);
    }
}

#[test]
fn damaged_or_truncated_media_never_serves_partial_plaintext() {
    let api = NativeApi::new().unwrap();
    let directory = tempfile::tempdir().unwrap();
    api.configure_storage(directory.path()).unwrap();
    let id = ResourceCacheIdentity {
        id: "fixture".into(),
        encryption_key: [3; 32],
    };
    api.store_disk_resource(&id, &preview(1024));
    let path = api.resource_cache_file(&id).unwrap();
    let mut bytes = std::fs::read(&path).unwrap();
    for length in [0, 35, 36, bytes.len() - 1] {
        std::fs::write(&path, &bytes[..length]).unwrap();
        assert!(api.load_disk_resource(&id).is_none());
    }
    bytes[30] ^= 1;
    std::fs::write(&path, &bytes).unwrap();
    assert!(api.load_disk_resource(&id).is_none());
}

#[test]
fn burst_of_previews_keeps_existing_resources_and_stays_within_the_disk_limit() {
    let api = NativeApi::new().unwrap();
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("media-cache");
    std::fs::create_dir_all(&dir).unwrap();
    for i in 0..400 {
        std::fs::write(dir.join(format!("old-{i}.bin")), b"fixture").unwrap();
    }
    api.configure_storage(root.path()).unwrap();
    let asset = preview(256);
    // Alternate full rescans with warm writes on the same filesystem.
    // Keep the timing diagnostic only; correctness must not depend on CPU load.
    let mut samples = [Vec::new(), Vec::new()];
    for i in 0..128 {
        let id = ResourceCacheIdentity {
            id: format!("fixture-{i}"),
            encryption_key: [42; 32],
        };
        if i % 2 == 0 {
            *api.disk_cache_lock.lock().unwrap() = None;
        }
        let start = Instant::now();
        api.store_disk_resource(&id, &asset);
        if i < 110 {
            samples[i % 2].push(start.elapsed().as_micros());
        }
        assert_eq!(
            api.load_disk_resource(&id).unwrap().body.as_slice(),
            asset.body.as_slice()
        );
        if i == 95 {
            assert_eq!(api.resource_cache_stats().disk_entries, 496);
        }
    }
    assert_eq!(
        api.resource_cache_stats().disk_entries,
        MAX_DISK_RESOURCE_CACHE_ENTRIES
    );
    for values in &mut samples {
        values.sort_unstable();
    }
    eprintln!(
        "median preview write (us), scan: {}, warm: {}",
        samples[0][27], samples[1][27]
    );
}
