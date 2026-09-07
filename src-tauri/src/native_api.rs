use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use reqwest::{
    blocking::Client,
    cookie::CookieStore as ReqwestCookieStore,
    header::{HeaderName, HeaderValue},
    redirect::Policy,
    Method, Url,
};
use reqwest_cookie_store::{CookieStore, CookieStoreMutex};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::{BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::http::{Request, Response, StatusCode};

const PRODUCTION_ORIGIN: &str = "https://151.243.181.177";
const MAX_REQUEST_BYTES: usize = 105 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 110 * 1024 * 1024;
const MAX_CACHED_RESOURCE_BYTES: usize = 32 * 1024 * 1024;
const MAX_RESOURCE_CACHE_BYTES: usize = 96 * 1024 * 1024;
const MAX_RESOURCE_CACHE_ENTRIES: usize = 64;
const MAX_DISK_RESOURCE_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_DISK_RESOURCE_CACHE_ENTRIES: usize = 256;
const RESOURCE_CACHE_MAGIC: &[u8; 8] = b"TKMEDIA1";
const RESOURCE_CACHE_NONCE_BYTES: usize = 12;
const TOKEN_HEADER: &str = "x-takt-native-token";
const TOKEN_QUERY: &str = "__takt_native_token";
const LOCAL_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];
const OPAQUE_WEBVIEW_ORIGIN: &str = "null";
const FORWARDED_RESPONSE_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "content-disposition",
    "cache-control",
    "etag",
    "last-modified",
];

#[derive(Clone)]
struct CachedResource {
    status: StatusCode,
    headers: Vec<(String, Vec<u8>)>,
    body: Vec<u8>,
}

#[derive(Default)]
struct ResourceCache {
    entries: HashMap<String, CachedResource>,
    order: VecDeque<String>,
    bytes: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ResourceCacheIdentity {
    id: String,
    encryption_key: [u8; 32],
}

pub struct NativeApi {
    token: String,
    client: Client,
    cookie_jar: Arc<CookieStoreMutex>,
    cookie_path: Mutex<Option<PathBuf>>,
    persistence_lock: Mutex<()>,
    resource_cache: Mutex<ResourceCache>,
    resource_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    resource_cache_path: Mutex<Option<PathBuf>>,
    disk_cache_lock: Mutex<()>,
}

impl NativeApi {
    pub fn new() -> Result<Arc<Self>, String> {
        let mut token = [0u8; 32];
        getrandom::fill(&mut token)
            .map_err(|error| format!("generate native API token: {error}"))?;
        let cookie_jar = Arc::new(CookieStoreMutex::new(CookieStore::new()));
        let client = Client::builder()
            .cookie_provider(cookie_jar.clone())
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .user_agent("Takt-Native/0.8")
            .build()
            .map_err(|error| format!("build native API client: {error}"))?;
        Ok(Arc::new(Self {
            token: URL_SAFE_NO_PAD.encode(token),
            client,
            cookie_jar,
            cookie_path: Mutex::new(None),
            persistence_lock: Mutex::new(()),
            resource_cache: Mutex::new(ResourceCache::default()),
            resource_locks: Mutex::new(HashMap::new()),
            resource_cache_path: Mutex::new(None),
            disk_cache_lock: Mutex::new(()),
        }))
    }

    pub fn configure_storage(&self, directory: &Path) -> Result<(), String> {
        fs::create_dir_all(directory)
            .map_err(|error| format!("create native session directory: {error}"))?;
        let path = directory.join("native-session-cookies.json");
        let loaded = match File::open(&path) {
            Ok(file) => cookie_store::serde::json::load_all(BufReader::new(file))
                .map_err(|error| format!("read native session: {error}"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => CookieStore::new(),
            Err(error) => return Err(format!("open native session: {error}")),
        };
        *self
            .cookie_jar
            .lock()
            .map_err(|_| "Native session lock is poisoned".to_owned())? = loaded;
        *self
            .cookie_path
            .lock()
            .map_err(|_| "Native session path lock is poisoned".to_owned())? = Some(path);
        let resource_cache_path = directory.join("media-cache");
        fs::create_dir_all(&resource_cache_path)
            .map_err(|error| format!("create native media cache: {error}"))?;
        *self
            .resource_cache_path
            .lock()
            .map_err(|_| "Native media-cache path lock is poisoned".to_owned())? =
            Some(resource_cache_path);
        Ok(())
    }

    fn persist_cookies(&self) -> Result<(), String> {
        let _persistence = self
            .persistence_lock
            .lock()
            .map_err(|_| "Native session persistence lock is poisoned".to_owned())?;
        let path = self
            .cookie_path
            .lock()
            .map_err(|_| "Native session path lock is poisoned".to_owned())?
            .clone()
            .ok_or_else(|| "Native session storage is not configured".to_owned())?;
        let temporary = path.with_extension("json.next");
        let file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temporary)
            .map_err(|error| format!("create native session snapshot: {error}"))?;
        let mut writer = BufWriter::new(file);
        let store = self
            .cookie_jar
            .lock()
            .map_err(|_| "Native session lock is poisoned".to_owned())?;
        cookie_store::serde::json::save_incl_expired_and_nonpersistent(&store, &mut writer)
            .map_err(|error| format!("serialize native session: {error}"))?;
        drop(store);
        writer
            .flush()
            .map_err(|error| format!("flush native session: {error}"))?;
        writer
            .get_ref()
            .sync_all()
            .map_err(|error| format!("sync native session: {error}"))?;
        drop(writer);
        if path.exists() {
            fs::remove_file(&path).map_err(|error| format!("rotate native session: {error}"))?;
        }
        fs::rename(&temporary, &path)
            .map_err(|error| format!("install native session: {error}"))?;
        if let Some(directory) = path.parent() {
            if let Ok(directory) = File::open(directory) {
                let _ = directory.sync_all();
            }
        }
        Ok(())
    }

    fn request_origin(request: &Request<Vec<u8>>) -> Option<&str> {
        request
            .headers()
            .get("origin")
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= 256 && !value.chars().any(char::is_control))
    }

    fn cors_origin<'a>(&self, request: &'a Request<Vec<u8>>) -> Option<&'a str> {
        Self::request_origin(request).filter(|value| {
            LOCAL_ORIGINS.contains(value)
                || *value == OPAQUE_WEBVIEW_ORIGIN
                || Self::supplied_query_token(request).as_deref() == Some(self.token.as_str())
        })
    }

    fn local_referrer(request: &Request<Vec<u8>>) -> bool {
        request
            .headers()
            .get("referer")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                LOCAL_ORIGINS
                    .iter()
                    .any(|origin| value == *origin || value.starts_with(&format!("{origin}/")))
            })
    }

    fn supplied_token(request: &Request<Vec<u8>>) -> Option<String> {
        if let Some(value) = request
            .headers()
            .get(TOKEN_HEADER)
            .and_then(|value| value.to_str().ok())
        {
            return Some(value.to_owned());
        }
        Self::supplied_query_token(request)
    }

    fn supplied_query_token(request: &Request<Vec<u8>>) -> Option<String> {
        Url::parse(&request.uri().to_string())
            .ok()?
            .query_pairs()
            .find_map(|(key, value)| (key == TOKEN_QUERY).then(|| value.into_owned()))
    }

    fn upstream_url(incoming: &Url) -> Result<Url, String> {
        let path = incoming.path();
        if !path.starts_with("/api/") && path != "/api" {
            return Err("Not found".to_owned());
        }
        let mut target =
            Url::parse(PRODUCTION_ORIGIN).map_err(|_| "Invalid upstream".to_owned())?;
        target.set_path(path);
        {
            let mut query = target.query_pairs_mut();
            for (key, value) in incoming.query_pairs() {
                if key != TOKEN_QUERY {
                    query.append_pair(&key, &value);
                }
            }
        }
        Ok(target)
    }

    fn response(
        status: StatusCode,
        body: impl Into<Vec<u8>>,
        origin: Option<&str>,
    ) -> Response<Vec<u8>> {
        let mut builder = Response::builder()
            .status(status)
            .header("content-type", "text/plain; charset=utf-8")
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff");
        if let Some(origin) = origin {
            builder = builder
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header("vary", "origin");
        }
        builder
            .body(body.into())
            .expect("static native API response")
    }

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

    fn resource_cache_key(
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
        let mut id_digest = Sha256::new();
        id_digest.update(b"takt-media-cache-id-v1\0");
        id_digest.update(target.as_str().as_bytes());
        id_digest.update(b"\0");
        id_digest.update(cookies.as_bytes());
        id_digest.update(b"\0");
        if let Some(range) = request.headers().get("range") {
            id_digest.update(range.as_bytes());
        }
        let mut key_digest = Sha256::new();
        key_digest.update(b"takt-media-cache-key-v1\0");
        key_digest.update(cookies.as_bytes());
        Some(ResourceCacheIdentity {
            id: URL_SAFE_NO_PAD.encode(id_digest.finalize()),
            encryption_key: key_digest.finalize().into(),
        })
    }

    fn resource_lock(&self, key: &str) -> Result<Arc<Mutex<()>>, String> {
        let mut locks = self
            .resource_locks
            .lock()
            .map_err(|_| "Native resource lock map is poisoned".to_owned())?;
        Ok(locks
            .entry(key.to_owned())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone())
    }

    fn cached_resource(&self, key: &str) -> Option<CachedResource> {
        let mut cache = self.resource_cache.lock().ok()?;
        let resource = cache.entries.get(key)?.clone();
        cache.order.retain(|item| item != key);
        cache.order.push_back(key.to_owned());
        Some(resource)
    }

    fn cache_resource(&self, key: String, resource: CachedResource) {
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

    fn resource_cache_file(&self, identity: &ResourceCacheIdentity) -> Option<PathBuf> {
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
        let mut plaintext = Vec::with_capacity(2 + 4 + headers.len() + resource.body.len());
        plaintext.extend_from_slice(&resource.status.as_u16().to_be_bytes());
        plaintext.extend_from_slice(&(headers.len() as u32).to_be_bytes());
        plaintext.extend_from_slice(&headers);
        plaintext.extend_from_slice(&resource.body);
        let mut nonce = [0u8; RESOURCE_CACHE_NONCE_BYTES];
        getrandom::fill(&mut nonce)
            .map_err(|error| format!("generate native media nonce: {error}"))?;
        let cipher = Aes256Gcm::new_from_slice(&identity.encryption_key)
            .map_err(|_| "Invalid native media-cache key".to_owned())?;
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &plaintext,
                    aad: identity.id.as_bytes(),
                },
            )
            .map_err(|_| "Encrypt native media cache failed".to_owned())?;
        let mut output = Vec::with_capacity(
            RESOURCE_CACHE_MAGIC.len() + RESOURCE_CACHE_NONCE_BYTES + ciphertext.len(),
        );
        output.extend_from_slice(RESOURCE_CACHE_MAGIC);
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&ciphertext);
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
        let plaintext = cipher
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
        Ok(CachedResource {
            status,
            headers,
            body: plaintext[6 + header_bytes..].to_vec(),
        })
    }

    fn load_disk_resource(&self, identity: &ResourceCacheIdentity) -> Option<CachedResource> {
        let path = self.resource_cache_file(identity)?;
        let _disk = self.disk_cache_lock.lock().ok()?;
        let file = File::open(&path).ok()?;
        let mut bytes = Vec::new();
        file.take((MAX_CACHED_RESOURCE_BYTES + 64 * 1024 + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        match Self::decode_disk_resource(identity, &bytes) {
            Ok(resource) => Some(resource),
            Err(_) => {
                let _ = fs::remove_file(path);
                None
            }
        }
    }

    fn prune_disk_resources(directory: &Path) {
        let Ok(entries) = fs::read_dir(directory) else {
            return;
        };
        let mut files = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) != Some("bin") {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                Some((
                    metadata.modified().ok(),
                    metadata.len(),
                    path,
                ))
            })
            .collect::<Vec<_>>();
        files.sort_by_key(|(modified, _, _)| *modified);
        let mut bytes = files.iter().map(|(_, size, _)| *size).sum::<u64>();
        while files.len() > MAX_DISK_RESOURCE_CACHE_ENTRIES
            || bytes > MAX_DISK_RESOURCE_CACHE_BYTES
        {
            let (_, size, path) = files.remove(0);
            if fs::remove_file(path).is_ok() {
                bytes = bytes.saturating_sub(size);
            }
        }
    }

    fn store_disk_resource(&self, identity: &ResourceCacheIdentity, resource: &CachedResource) {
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

    fn clear_resource_cache(&self) {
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

    fn resource_response(resource: CachedResource, origin: Option<&str>) -> Response<Vec<u8>> {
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
            .body(resource.body)
            .expect("cached native API response")
    }

    pub fn handle(&self, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let local_origin = self.cors_origin(&request);
        if request.method() == tauri::http::Method::OPTIONS {
            let Some(origin) = local_origin else {
                return Self::response(StatusCode::FORBIDDEN, "Forbidden", None);
            };
            return Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header(
                    "access-control-allow-methods",
                    "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
                )
                .header(
                    "access-control-allow-headers",
                    "Content-Type, X-CSRF-Token, X-Takt-Device-Id, X-Takt-Device-Label, X-Takt-Device-Key, X-Takt-Native-Token",
                )
                .header("access-control-max-age", "600")
                .header("vary", "origin")
                .body(Vec::new())
                .expect("static native API preflight response");
        }

        if Self::supplied_token(&request).as_deref() != Some(self.token.as_str()) {
            return Self::response(StatusCode::UNAUTHORIZED, "Unauthorized", local_origin);
        }
        if local_origin.is_none()
            && !Self::local_referrer(&request)
            && request
                .headers()
                .get(TOKEN_HEADER)
                .and_then(|value| value.to_str().ok())
                .is_some()
            && Self::supplied_query_token(&request).as_deref() != Some(self.token.as_str())
        {
            return Self::response(StatusCode::FORBIDDEN, "Forbidden", None);
        }
        if request.body().len() > MAX_REQUEST_BYTES {
            return Self::response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Request is too large",
                local_origin,
            );
        }

        let raw_uri = request.uri().to_string();
        let Ok(incoming_url) = Url::parse(&raw_uri) else {
            return Self::response(StatusCode::BAD_REQUEST, "Invalid URL", local_origin);
        };
        let target = match Self::upstream_url(&incoming_url) {
            Ok(target) => target,
            Err(error) if error == "Not found" => {
                return Self::response(StatusCode::NOT_FOUND, error, local_origin);
            }
            Err(error) => {
                return Self::response(StatusCode::INTERNAL_SERVER_ERROR, error, local_origin);
            }
        };

        let Ok(method) = Method::from_bytes(request.method().as_str().as_bytes()) else {
            return Self::response(
                StatusCode::METHOD_NOT_ALLOWED,
                "Invalid method",
                local_origin,
            );
        };
        let clears_resource_cache = method == Method::POST && target.path() == "/api/auth/logout";
        let cache_identity = self.resource_cache_key(&request, &target, &method);
        let resource_lock = match cache_identity
            .as_ref()
            .map(|identity| self.resource_lock(&identity.id))
        {
            Some(Ok(lock)) => Some(lock),
            Some(Err(error)) => {
                return Self::response(StatusCode::INTERNAL_SERVER_ERROR, error, local_origin);
            }
            None => None,
        };
        let _resource_guard = match resource_lock.as_ref().map(|lock| lock.lock()) {
            Some(Ok(guard)) => Some(guard),
            Some(Err(_)) => {
                return Self::response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Native resource lock is poisoned",
                    local_origin,
                );
            }
            None => None,
        };
        if let Some(identity) = cache_identity.as_ref() {
            if let Some(resource) = self.cached_resource(&identity.id) {
                return Self::resource_response(resource, local_origin);
            }
            if let Some(resource) = self.load_disk_resource(identity) {
                self.cache_resource(identity.id.clone(), resource.clone());
                return Self::resource_response(resource, local_origin);
            }
        }
        let mut upstream = self.client.request(method, target);
        for name in [
            "accept",
            "accept-language",
            "content-type",
            "range",
            "if-none-match",
            "if-modified-since",
            "x-csrf-token",
            "x-takt-device-id",
            "x-takt-device-label",
            "x-takt-device-key",
        ] {
            if let Some(value) = request.headers().get(name) {
                if let (Ok(name), Ok(value)) = (
                    HeaderName::from_bytes(name.as_bytes()),
                    HeaderValue::from_bytes(value.as_bytes()),
                ) {
                    upstream = upstream.header(name, value);
                }
            }
        }
        if !request.body().is_empty() {
            upstream = upstream.body(request.body().clone());
        }
        let mut upstream = match upstream.send() {
            Ok(response) => response,
            Err(_) => {
                return Self::response(
                    StatusCode::BAD_GATEWAY,
                    "Upstream unavailable",
                    local_origin,
                );
            }
        };
        if upstream
            .content_length()
            .is_some_and(|size| size > MAX_RESPONSE_BYTES as u64)
        {
            return Self::response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Response is too large",
                local_origin,
            );
        }
        let status =
            StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let upstream_headers = upstream.headers().clone();
        if upstream_headers.contains_key(reqwest::header::SET_COOKIE) {
            if self.persist_cookies().is_err() {
                return Self::response(
                    StatusCode::INSUFFICIENT_STORAGE,
                    "Could not persist native session",
                    local_origin,
                );
            }
        }
        let mut body = Vec::new();
        match upstream
            .by_ref()
            .take((MAX_RESPONSE_BYTES + 1) as u64)
            .read_to_end(&mut body)
        {
            Ok(_) if body.len() <= MAX_RESPONSE_BYTES => {}
            _ => {
                return Self::response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Response is too large",
                    local_origin,
                );
            }
        }

        let cached_headers = FORWARDED_RESPONSE_HEADERS
            .iter()
            .filter_map(|name| {
                upstream_headers
                    .get(*name)
                    .map(|value| ((*name).to_owned(), value.as_bytes().to_vec()))
            })
            .collect::<Vec<_>>();
        if matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT)
            && upstream_headers
                .get("content-type")
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| {
                    let value = value.to_ascii_lowercase();
                    value.starts_with("image/") || value.starts_with("video/")
                })
        {
            if let Some(identity) = cache_identity.as_ref() {
                let resource = CachedResource {
                    status,
                    headers: cached_headers.clone(),
                    body: body.clone(),
                };
                self.cache_resource(identity.id.clone(), resource.clone());
                self.store_disk_resource(identity, &resource);
            }
        }
        if clears_resource_cache && status.is_success() {
            self.clear_resource_cache();
        }
        let mut response = Response::builder().status(status);
        for name in FORWARDED_RESPONSE_HEADERS {
            if let Some(value) = upstream_headers.get(*name) {
                if let Ok(value) = tauri::http::HeaderValue::from_bytes(value.as_bytes()) {
                    response = response.header(*name, value);
                }
            }
        }
        if let Some(origin) = local_origin {
            response = response
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header("vary", "origin");
        }
        response
            .header("x-content-type-options", "nosniff")
            .body(body)
            .unwrap_or_else(|_| {
                Self::response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Invalid upstream response",
                    local_origin,
                )
            })
    }

    fn token(&self) -> String {
        self.token.clone()
    }
}

#[tauri::command]
pub fn native_transport_token(api: tauri::State<'_, Arc<NativeApi>>) -> String {
    api.token()
}

#[cfg(test)]
mod tests {
    use super::*;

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
            preflight.headers().get("access-control-allow-origin").unwrap(),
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
            allowed.headers().get("access-control-allow-origin").unwrap(),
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
        assert_eq!(
            NativeApi::supplied_token(&incoming).as_deref(),
            Some(api.token.as_str())
        );
        assert_eq!(
            NativeApi::supplied_query_token(&incoming).as_deref(),
            Some(api.token.as_str())
        );
    }

    #[test]
    fn launch_token_is_removed_before_the_upstream_request() {
        let incoming = Url::parse(
            "https://takt-api.localhost/api/attachments/7?download=1&__takt_native_token=secret",
        )
        .unwrap();
        let upstream = NativeApi::upstream_url(&incoming).unwrap();
        assert_eq!(
            upstream.as_str(),
            "https://151.243.181.177/api/attachments/7?download=1"
        );
        assert!(!upstream.as_str().contains("secret"));
        assert!(
            NativeApi::upstream_url(&Url::parse("https://takt-api.localhost/admin").unwrap())
                .is_err()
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
        assert!(api.resource_cache_key(&incoming, &target, &Method::GET).is_none());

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
            body: b"private-image".to_vec(),
        };
        api.cache_resource(
            first_key.id.clone(),
            private_resource.clone(),
        );
        api.store_disk_resource(&first_key, &private_resource);
        assert_eq!(api.cached_resource(&first_key.id).unwrap().body, b"private-image");
        assert_eq!(api.load_disk_resource(&first_key).unwrap().body, b"private-image");
        let encrypted = fs::read(api.resource_cache_file(&first_key).unwrap()).unwrap();
        assert!(!encrypted.windows(b"private-image".len()).any(|value| value == b"private-image"));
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
                    body: vec![index as u8],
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
                .resource_cache_key(
                    &incoming,
                    &Url::parse(blocked).unwrap(),
                    &Method::GET,
                )
                .is_none());
        }
        fs::remove_dir_all(directory).unwrap();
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
        fs::remove_dir_all(directory).unwrap();
    }
}
