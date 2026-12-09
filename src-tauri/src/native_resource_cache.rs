use aes_gcm::{
    aead::{Aead, AeadInPlace, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use super::{
    CachedResource, NativeApi, NativeCacheStats, ResourceCache, ResourceCacheIdentity,
    MAX_CACHED_RESOURCE_BYTES, MAX_DISK_RESOURCE_CACHE_AGE, MAX_DISK_RESOURCE_CACHE_BYTES,
    MAX_DISK_RESOURCE_CACHE_ENTRIES, MAX_RESOURCE_CACHE_BYTES, MAX_RESOURCE_CACHE_ENTRIES,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{cookie::CookieStore as ReqwestCookieStore, Method, Url};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::Ordering, mpsc::sync_channel, Arc, Mutex, Weak},
    time::{Duration, SystemTime},
};
use tauri::http::{Request, Response, StatusCode};

const MEDIA_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const RESOURCE_CACHE_MAGIC: &[u8; 8] = b"TKMEDIA1";
const RESOURCE_CACHE_NONCE_BYTES: usize = 12;

impl NativeApi {
    fn cacheable_resource_path(path: &str) -> bool {
        let avatar = path
            .strip_prefix("/api/users/")
            .and_then(|value| value.strip_suffix("/avatar"))
            .is_some_and(|value| {
                !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
            });
        let attachment = path
            .strip_prefix("/api/attachments/")
            .is_some_and(|value| {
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
        let session = cookies.to_str().ok()?.split(';').find_map(|pair| pair.trim().strip_prefix("session="))?;
        if session.is_empty() { return None; }
        // Flask signs payload.timestamp.signature. Renewal changes only the
        // last two fields. The payload includes the random login CSRF token,
        // so another login/account still receives a separate private cache.
        // We do not authenticate a cookie here: this is our server cookie jar.
        let mut fields = session.rsplitn(3, '.');
        let _signature = fields.next();
        let _timestamp = fields.next();
        let stable_session = fields.next().filter(|value| !value.is_empty()).unwrap_or(session);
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
        if let Some(lock) = locks.get(key).and_then(Weak::upgrade) { return Ok(lock); }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(key.to_owned(), Arc::downgrade(&lock));
        Ok(lock)
    }

    pub(super) fn bounded_media_range(request: &Request<Vec<u8>>, target: &Url, complete_media: bool) -> Option<String> {
        if request.method() != Method::GET || !target.path().starts_with("/api/attachments/")
            || complete_media
            || target.query_pairs().any(|(key, value)| key == "download" && value == "1") { return None; }
        let range = match request.headers().get("range") {
            Some(value) => value.to_str().ok()?,
            None if target.query_pairs().any(|(key, value)| key == "playback" && matches!(value.as_ref(), "1" | "compat" | "full" | "original")) => "bytes=0-",
            None => return None,
        };
        let start: u64 = range.strip_prefix("bytes=")?.strip_suffix('-')?.parse().ok()?;
        Some(format!("bytes={start}-{}", start.checked_add(MEDIA_RANGE_CHUNK_BYTES - 1)?))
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
        let value = headers.iter().find(|(name, _)| name == "cache-control")
            .and_then(|(_, value)| std::str::from_utf8(value).ok()).unwrap_or("");
        let mut age = 3600;
        for directive in value.split(',').map(str::trim) {
            if directive.eq_ignore_ascii_case("no-store") || directive.eq_ignore_ascii_case("no-cache") { return 0; }
            if let Some(value) = directive.strip_prefix("max-age=") {
                age = value.trim_matches('"').parse::<u64>().unwrap_or(0).min(MAX_DISK_RESOURCE_CACHE_AGE.as_secs());
            }
        }
        age
    }

    pub(super) fn cache_resource(&self, key: String, resource: CachedResource) {
        if resource.body.len() > MAX_CACHED_RESOURCE_BYTES {
            return;
        }
        let Ok(mut cache) = self.resource_cache.lock() else {
            return;
        };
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

    pub(super) fn resource_cache_file(&self, identity: &ResourceCacheIdentity) -> Option<PathBuf> {
        self.resource_cache_path
            .lock()
            .ok()?
            .as_ref()
            .map(|directory| directory.join(format!("{}.bin", identity.id)))
    }

    fn encode_disk_resource(
        identity: &ResourceCacheIdentity,
        resource: &CachedResource,
    ) -> Result<Vec<u8>, String> {
        let headers = serde_json::to_vec(&resource.headers)
            .map_err(|error| format!("serialize native media headers: {error}"))?;
        let mut nonce = [0u8; RESOURCE_CACHE_NONCE_BYTES];
        getrandom::fill(&mut nonce)
            .map_err(|error| format!("generate native media nonce: {error}"))?;
        let cipher = Aes256Gcm::new_from_slice(&identity.encryption_key)
            .map_err(|_| "Invalid native media-cache key".to_owned())?;
        let prefix = RESOURCE_CACHE_MAGIC.len() + RESOURCE_CACHE_NONCE_BYTES;
        let mut output = Vec::with_capacity(
            prefix + 6 + headers.len() + resource.body.len() + 16,
        );
        output.extend_from_slice(RESOURCE_CACHE_MAGIC);
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&resource.status.as_u16().to_be_bytes());
        output.extend_from_slice(&(headers.len() as u32).to_be_bytes());
        output.extend_from_slice(&headers);
        output.extend_from_slice(&resource.body);
        // Preserve the file format while encrypting the single output buffer.
        let tag = cipher.encrypt_in_place_detached(
            Nonce::from_slice(&nonce), identity.id.as_bytes(), &mut output[prefix..],
        ).map_err(|_| "Encrypt native media cache failed".to_owned())?;
        output.extend_from_slice(&tag);
        Ok(output)
    }

    fn decode_disk_resource(
        identity: &ResourceCacheIdentity,
        bytes: &[u8],
    ) -> Result<CachedResource, String> {
        let prefix = RESOURCE_CACHE_MAGIC.len() + RESOURCE_CACHE_NONCE_BYTES;
        if bytes.len() < prefix + 16
            || bytes.len() > MAX_CACHED_RESOURCE_BYTES + 64 * 1024
            || bytes.get(..RESOURCE_CACHE_MAGIC.len()) != Some(RESOURCE_CACHE_MAGIC)
        {
            return Err("Invalid native media-cache file".to_owned());
        }
        let cipher = Aes256Gcm::new_from_slice(&identity.encryption_key)
            .map_err(|_| "Invalid native media-cache key".to_owned())?;
        let mut plaintext = cipher
            .decrypt(
                Nonce::from_slice(&bytes[RESOURCE_CACHE_MAGIC.len()..prefix]),
                Payload {
                    msg: &bytes[prefix..],
                    aad: identity.id.as_bytes(),
                },
            )
            .map_err(|_| "Native media cache could not be authenticated".to_owned())?;
        if plaintext.len() < 6 {
            return Err("Invalid native media-cache payload".to_owned());
        }
        let status = StatusCode::from_u16(u16::from_be_bytes([plaintext[0], plaintext[1]]))
            .map_err(|_| "Invalid native media-cache status".to_owned())?;
        let header_bytes = u32::from_be_bytes([
            plaintext[2],
            plaintext[3],
            plaintext[4],
            plaintext[5],
        ]) as usize;
        if header_bytes > 64 * 1024 || 6 + header_bytes > plaintext.len() {
            return Err("Invalid native media-cache headers".to_owned());
        }
        let headers = serde_json::from_slice(&plaintext[6..6 + header_bytes])
            .map_err(|error| format!("read native media headers: {error}"))?;
        plaintext.drain(..6 + header_bytes);
        Ok(CachedResource {
            status,
            headers,
            body: Arc::new(plaintext),
            expires_at: SystemTime::now() + Duration::from_secs(3600),
        })
    }

    pub(super) fn load_disk_resource(&self, identity: &ResourceCacheIdentity) -> Option<CachedResource> {
        let path = self.resource_cache_file(identity)?;
        let file = File::open(&path).ok()?;
        let modified = file.metadata().ok()?.modified().ok()?;
        let mut bytes = Vec::new();
        file.take((MAX_CACHED_RESOURCE_BYTES + 64 * 1024 + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        match Self::decode_disk_resource(identity, &bytes) {
            Ok(mut resource) => {
                let age = Self::resource_max_age(&resource.headers);
                resource.expires_at = modified + Duration::from_secs(age);
                if resource.expires_at <= SystemTime::now() { let _ = fs::remove_file(path); return None; }
                Some(resource)
            },
            Err(_) => {
                let _ = fs::remove_file(path);
                None
            }
        }
    }

    pub(super) fn prune_disk_resources(directory: &Path) {
        let Ok(entries) = fs::read_dir(directory) else {
            return;
        };
        let now = SystemTime::now();
        let mut files = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) != Some("bin") {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                let modified = metadata.modified().ok();
                if modified
                    .and_then(|value| now.duration_since(value).ok())
                    .is_some_and(|age| age > MAX_DISK_RESOURCE_CACHE_AGE)
                {
                    let _ = fs::remove_file(path);
                    return None;
                }
                Some((
                    modified,
                    metadata.len(),
                    path,
                ))
            })
            .collect::<Vec<_>>();
        let mut bytes = files.iter().map(|(_, size, _)| *size).sum::<u64>();
        let mut remaining = files.len();
        if remaining <= MAX_DISK_RESOURCE_CACHE_ENTRIES && bytes <= MAX_DISK_RESOURCE_CACHE_BYTES {
            return;
        }
        files.sort_by_key(|(modified, _, _)| *modified);
        for (_, size, path) in files {
            if remaining <= MAX_DISK_RESOURCE_CACHE_ENTRIES && bytes <= MAX_DISK_RESOURCE_CACHE_BYTES {
                break;
            }
            remaining -= 1;
            if fs::remove_file(path).is_ok() {
                bytes = bytes.saturating_sub(size);
            }
        }
    }

    pub(super) fn store_disk_resource(&self, identity: &ResourceCacheIdentity, resource: &CachedResource) {
        self.store_disk_resource_at_generation(identity, resource, self.cache_generation.load(Ordering::Acquire));
    }

    pub(super) fn queue_disk_resource(self: &Arc<Self>, identity: ResourceCacheIdentity, resource: CachedResource, generation: u64) {
        // A burst of tiny avatars/posters must not be discarded behind two
        // large video writes. The additional queue retains at most 8 MiB and
        // shares immutable buffers; the original large-resource bound remains.
        let small = resource.body.len() <= 512 * 1024;
        let queue = if small { &self.preview_cache_sender } else { &self.disk_cache_sender };
        let Ok(mut sender) = queue.lock() else { return; };
        if sender.is_none() {
            let (tx, rx) = sync_channel::<(ResourceCacheIdentity, CachedResource, u64)>(if small { 16 } else { 2 });
            let api = Arc::downgrade(self);
            if std::thread::Builder::new().name("takt-media-cache".into()).spawn(move || {
                while let Ok((identity, resource, generation)) = rx.recv() {
                    let Some(api) = api.upgrade() else { break; };
                    api.store_disk_resource_at_generation(&identity, &resource, generation);
                }
            }).is_err() { return; }
            *sender = Some(tx);
        }
        // Disk persistence is best effort. A full queue must not delay playback.
        let _ = sender.as_ref().unwrap().try_send((identity, resource, generation));
    }

    pub(super) fn store_disk_resource_at_generation(&self, identity: &ResourceCacheIdentity, resource: &CachedResource, generation: u64) {
        if resource.body.len() > MAX_CACHED_RESOURCE_BYTES {
            return;
        }
        let Some(path) = self.resource_cache_file(identity) else {
            return;
        };
        let Ok(bytes) = Self::encode_disk_resource(identity, resource) else {
            return;
        };
        let Some(directory) = path.parent() else {
            return;
        };
        let Ok(_disk) = self.disk_cache_lock.lock() else {
            return;
        };
        if generation != self.cache_generation.load(Ordering::Acquire) { return; }
        let temporary = directory.join(format!("{}.next", identity.id));
        let written = (|| -> Result<(), std::io::Error> {
            let mut file = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&temporary)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            fs::rename(&temporary, &path)?;
            Ok(())
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
            return;
        }
        Self::prune_disk_resources(directory);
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
        let (Some(directory), Ok(_disk)) = (directory, self.disk_cache_lock.lock()) else {
            return;
        };
        if let Ok(entries) = fs::read_dir(directory) {
            for entry in entries.flatten() {
                if entry.path().is_file() {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }

    pub(super) fn resource_response(resource: CachedResource, origin: Option<&str>) -> Response<Vec<u8>> {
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

    pub fn handle(self: &Arc<Self>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        self.handle_stream(request, None)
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
            .map(|entries| entries.filter_map(Result::ok).filter_map(|entry| {
                let path = entry.path();
                (path.extension().and_then(|value| value.to_str()) == Some("bin"))
                    .then(|| entry.metadata().ok().map(|metadata| metadata.len()))
                    .flatten()
            }).fold((0u64, 0usize), |(bytes, count), size| (bytes.saturating_add(size), count + 1)))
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
