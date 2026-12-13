//! Account-scoped media identities, playback ranges and the memory LRU.
//! The same cache generation protects against late network and disk results.

use super::{
    protocol::FORWARDED_RESPONSE_HEADERS, session::session_partition, CachedResource, NativeApi,
    NativeCacheStats, ResourceCache, ResourceCacheIdentity, MAX_CACHED_RESOURCE_BYTES,
    MAX_DISK_RESOURCE_CACHE_AGE, MAX_DISK_RESOURCE_CACHE_BYTES, MAX_RESOURCE_CACHE_BYTES,
    MAX_RESOURCE_CACHE_ENTRIES,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{cookie::CookieStore as ReqwestCookieStore, Method, Url};
use sha2::{Digest, Sha256};
use std::{
    fs,
    sync::{atomic::Ordering, Arc, Mutex, Weak},
    time::{Duration, SystemTime},
};
use tauri::http::{Request, Response, StatusCode};

const MEDIA_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;

impl NativeApi {
    fn cacheable_resource_path(path: &str) -> bool {
        let avatar = path
            .strip_prefix("/api/users/")
            .and_then(|value| value.strip_suffix("/avatar"))
            .is_some_and(|value| {
                !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
            });
        let attachment = path.strip_prefix("/api/attachments/").is_some_and(|value| {
            !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
        });
        avatar || attachment
    }

    pub(super) fn resource_cache_key(
        &self,
        request: &Request<Vec<u8>>,
        target: &Url,
        method: &Method,
    ) -> Option<ResourceCacheIdentity> {
        if *method != Method::GET
            || !Self::cacheable_resource_path(target.path())
            || target
                .query_pairs()
                .any(|(key, value)| key == "download" && value == "1")
        {
            return None;
        }
        let cookies = ReqwestCookieStore::cookies(self.cookie_jar.as_ref(), target)?;
        let stable_session = session_partition(cookies.to_str().ok()?)?;
        let secret = *self.resource_cache_secret.lock().ok()?;
        let mut id_digest = Sha256::new();
        id_digest.update(b"takt-media-cache-id-v2\0");
        id_digest.update(secret);
        id_digest.update(target.as_str().as_bytes());
        id_digest.update(b"\0");
        id_digest.update(stable_session.as_bytes());
        id_digest.update(b"\0");
        if let Some(range) = request.headers().get("range") {
            id_digest.update(range.as_bytes());
        }
        let mut key_digest = Sha256::new();
        key_digest.update(b"takt-media-cache-key-v2\0");
        key_digest.update(secret);
        key_digest.update(stable_session.as_bytes());
        Some(ResourceCacheIdentity {
            id: URL_SAFE_NO_PAD.encode(id_digest.finalize()),
            encryption_key: key_digest.finalize().into(),
        })
    }

    pub(super) fn resource_lock(&self, key: &str) -> Result<Arc<Mutex<()>>, String> {
        let mut locks = self
            .resource_locks
            .lock()
            .map_err(|_| "Native resource lock map is poisoned".to_owned())?;
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(key).and_then(Weak::upgrade) {
            return Ok(lock);
        }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(key.to_owned(), Arc::downgrade(&lock));
        Ok(lock)
    }

    pub(super) fn bounded_media_range(
        request: &Request<Vec<u8>>,
        target: &Url,
        complete_media: bool,
    ) -> Option<String> {
        if request.method() != Method::GET
            || !target.path().starts_with("/api/attachments/")
            || complete_media
            || target
                .query_pairs()
                .any(|(key, value)| key == "download" && value == "1")
        {
            return None;
        }
        let range = match request.headers().get("range") {
            Some(value) => value.to_str().ok()?,
            None if target.query_pairs().any(|(key, value)| {
                key == "playback" && matches!(value.as_ref(), "1" | "compat" | "full" | "original")
            }) =>
            {
                "bytes=0-"
            }
            None => return None,
        };
        let start: u64 = range
            .strip_prefix("bytes=")?
            .strip_suffix('-')?
            .parse()
            .ok()?;
        Some(format!(
            "bytes={start}-{}",
            start.checked_add(MEDIA_RANGE_CHUNK_BYTES - 1)?
        ))
    }

    pub(super) fn cached_resource(&self, key: &str) -> Option<CachedResource> {
        let mut cache = self.resource_cache.lock().ok()?;
        let resource = cache.entries.get(key)?.clone();
        if resource.expires_at <= SystemTime::now() {
            cache.entries.remove(key);
            cache.bytes = cache.bytes.saturating_sub(resource.body.len());
            cache.order.retain(|item| item != key);
            return None;
        }
        if cache.order.back().is_none_or(|item| item != key) {
            if let Some(index) = cache.order.iter().position(|item| item == key) {
                if let Some(key) = cache.order.remove(index) {
                    cache.order.push_back(key);
                }
            }
        }
        Some(resource)
    }

    pub(super) fn resource_max_age(headers: &[(String, Vec<u8>)]) -> u64 {
        let value = headers
            .iter()
            .find(|(name, _)| name == "cache-control")
            .and_then(|(_, value)| std::str::from_utf8(value).ok())
            .unwrap_or("");
        let mut age = 3600;
        for directive in value.split(',').map(str::trim) {
            if directive.eq_ignore_ascii_case("no-store")
                || directive.eq_ignore_ascii_case("no-cache")
            {
                return 0;
            }
            if let Some(value) = directive.strip_prefix("max-age=") {
                age = value
                    .trim_matches('"')
                    .parse::<u64>()
                    .unwrap_or(0)
                    .min(MAX_DISK_RESOURCE_CACHE_AGE.as_secs());
            }
        }
        age
    }

    // Only materialize headers for actual candidates. Ordinary JSON and
    // mutation responses never enter this function.
    pub(super) fn remember_media_response(
        self: &Arc<Self>,
        identity: ResourceCacheIdentity,
        status: StatusCode,
        upstream_headers: &reqwest::header::HeaderMap,
        body: &[u8],
        generation: u64,
    ) {
        if generation != self.cache_generation.load(Ordering::Acquire)
            || body.len() > MAX_CACHED_RESOURCE_BYTES
            || !matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT)
            || !upstream_headers.get("content-type").is_some_and(|value| {
                let prefix = value.as_bytes().get(..6).unwrap_or_default();
                prefix.eq_ignore_ascii_case(b"image/") || prefix.eq_ignore_ascii_case(b"video/")
            })
        {
            return;
        }
        let cached_headers = FORWARDED_RESPONSE_HEADERS
            .iter()
            .filter_map(|name| {
                upstream_headers
                    .get(*name)
                    .map(|value| ((*name).to_owned(), value.as_bytes().to_vec()))
            })
            .collect::<Vec<_>>();
        let cache_max_age = Self::resource_max_age(&cached_headers);
        if cache_max_age == 0 {
            return;
        }
        let resource = CachedResource {
            status,
            headers: cached_headers,
            body: Arc::new(body.to_vec()),
            expires_at: SystemTime::now() + Duration::from_secs(cache_max_age),
        };
        self.cache_resource_at_generation(identity.id.clone(), resource.clone(), generation);
        self.queue_disk_resource(identity, resource, generation);
    }

    #[cfg(test)]
    pub(super) fn cache_resource(&self, key: String, resource: CachedResource) {
        self.cache_resource_at_generation(
            key,
            resource,
            self.cache_generation.load(Ordering::Acquire),
        );
    }

    pub(super) fn cache_resource_at_generation(
        &self,
        key: String,
        resource: CachedResource,
        generation: u64,
    ) {
        if resource.body.len() > MAX_CACHED_RESOURCE_BYTES {
            return;
        }
        let Ok(mut cache) = self.resource_cache.lock() else {
            return;
        };
        // Test while holding the same mutex that clear_resource_cache uses.
        // An earlier read or request must not repopulate a cleared cache.
        if self.cache_generation.load(Ordering::Acquire) != generation {
            return;
        }
        if let Some(previous) = cache.entries.remove(&key) {
            cache.bytes = cache.bytes.saturating_sub(previous.body.len());
            cache.order.retain(|item| item != &key);
        }
        cache.bytes += resource.body.len();
        cache.order.push_back(key.clone());
        cache.entries.insert(key, resource);
        while cache.entries.len() > MAX_RESOURCE_CACHE_ENTRIES
            || cache.bytes > MAX_RESOURCE_CACHE_BYTES
        {
            let Some(oldest) = cache.order.pop_front() else {
                break;
            };
            if let Some(removed) = cache.entries.remove(&oldest) {
                cache.bytes = cache.bytes.saturating_sub(removed.body.len());
            }
        }
    }

    pub(super) fn clear_resource_cache(&self) {
        self.cache_generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut cache) = self.resource_cache.lock() {
            *cache = ResourceCache::default();
        }
        let directory = self
            .resource_cache_path
            .lock()
            .ok()
            .and_then(|value| value.clone());
        let (Some(directory), Ok(mut budget)) = (directory, self.disk_cache_lock.lock()) else {
            return;
        };
        *budget = None;
        if let Ok(entries) = fs::read_dir(directory) {
            for entry in entries.flatten() {
                if entry.path().is_file() {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }

    pub(super) fn resource_response(
        resource: CachedResource,
        origin: Option<&str>,
    ) -> Response<Vec<u8>> {
        let mut response = Response::builder().status(resource.status);
        for (name, value) in resource.headers {
            if let Ok(value) = tauri::http::HeaderValue::from_bytes(&value) {
                response = response.header(name, value);
            }
        }
        if let Some(origin) = origin {
            response = response
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header("vary", "origin");
        }
        response
            .header("x-content-type-options", "nosniff")
            .body(Arc::try_unwrap(resource.body).unwrap_or_else(|shared| (*shared).clone()))
            .expect("cached native API response")
    }

    pub(super) fn resource_cache_stats(&self) -> NativeCacheStats {
        let (memory_bytes, memory_entries) = self
            .resource_cache
            .lock()
            .map(|cache| (cache.bytes, cache.entries.len()))
            .unwrap_or_default();
        let directory = self
            .resource_cache_path
            .lock()
            .ok()
            .and_then(|value| value.clone());
        let (disk_bytes, disk_entries) = directory
            .and_then(|directory| fs::read_dir(directory).ok())
            .map(|entries| {
                entries
                    .filter_map(Result::ok)
                    .filter_map(|entry| {
                        let path = entry.path();
                        (path.extension().and_then(|value| value.to_str()) == Some("bin"))
                            .then(|| entry.metadata().ok().map(|metadata| metadata.len()))
                            .flatten()
                    })
                    .fold((0u64, 0usize), |(bytes, count), size| {
                        (bytes.saturating_add(size), count + 1)
                    })
            })
            .unwrap_or_default();
        NativeCacheStats {
            memory_bytes,
            memory_entries,
            memory_limit_bytes: MAX_RESOURCE_CACHE_BYTES,
            disk_bytes,
            disk_entries,
            disk_limit_bytes: MAX_DISK_RESOURCE_CACHE_BYTES,
        }
    }
}
