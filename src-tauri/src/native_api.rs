use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use aes_gcm::{
    aead::{Aead, AeadInPlace, Payload},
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
    sync::{Arc, Mutex, Weak, mpsc::{sync_channel, SyncSender}, atomic::{AtomicU64, Ordering}},
    time::{Duration, SystemTime},
};
use tauri::http::{Request, Response, StatusCode};

const PRODUCTION_ORIGIN: &str = "https://151.243.181.177";
const MAX_REQUEST_BYTES: usize = 105 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 110 * 1024 * 1024;
const MAX_CACHED_RESOURCE_BYTES: usize = 32 * 1024 * 1024;
const MEDIA_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const MAX_RESOURCE_CACHE_BYTES: usize = 32 * 1024 * 1024;
const MAX_RESOURCE_CACHE_ENTRIES: usize = 64;
const MAX_DISK_RESOURCE_CACHE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DISK_RESOURCE_CACHE_ENTRIES: usize = 512;
const MAX_DISK_RESOURCE_CACHE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

fn request_timeout(method: &Method, path: &str) -> Option<Duration> {
    if method != Method::GET { return None; }
    if path == "/api/events" { return Some(Duration::from_secs(32)); }
    let history = path.strip_prefix("/api/chats/").and_then(|value| value.strip_suffix("/messages"))
        .is_some_and(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()));
    (history || matches!(path, "/api/state" | "/api/session" | "/api/version"))
        .then(|| Duration::from_secs(20))
}

pub(crate) fn cancellable_sync_read(method: &str, path: &str) -> bool {
    method == "GET" && request_timeout(&Method::GET, path.split('?').next().unwrap_or(path)).is_some()
}
const RESOURCE_CACHE_MAGIC: &[u8; 8] = b"TKMEDIA1";
const RESOURCE_CACHE_NONCE_BYTES: usize = 12;
const TOKEN_HEADER: &str = "x-takt-native-token";
const TOKEN_QUERY: &str = "__takt_native_token";
const COMPLETE_MEDIA_QUERY: &str = "__takt_native_complete";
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
const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "accept", "accept-language", "content-type", "range", "if-none-match", "if-modified-since",
    "x-csrf-token", "x-takt-device-id", "x-takt-device-label", "x-takt-device-key", "x-takt-features",
];

#[derive(Clone)]
struct CachedResource {
    status: StatusCode,
    headers: Vec<(String, Vec<u8>)>,
    body: Arc<Vec<u8>>,
    expires_at: SystemTime,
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

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCacheStats {
    memory_bytes: usize,
    memory_entries: usize,
    memory_limit_bytes: usize,
    disk_bytes: u64,
    disk_entries: usize,
    disk_limit_bytes: u64,
}

pub struct NativeApi {
    token: String,
    client: Client,
    sync_client: reqwest::Client,
    cookie_jar: Arc<CookieStoreMutex>,
    cookie_path: Mutex<Option<PathBuf>>,
    persistence_lock: Mutex<()>,
    resource_cache: Mutex<ResourceCache>,
    resource_locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    resource_cache_secret: Mutex<[u8; 32]>,
    resource_cache_path: Mutex<Option<PathBuf>>,
    disk_cache_lock: Mutex<()>,
    disk_cache_sender: Mutex<Option<SyncSender<(ResourceCacheIdentity, CachedResource, u64)>>>,
    preview_cache_sender: Mutex<Option<SyncSender<(ResourceCacheIdentity, CachedResource, u64)>>>,
    cache_generation: AtomicU64,
}

impl NativeApi {
    pub fn session_cookie_header(&self) -> Result<String, String> {
        let target = Url::parse(PRODUCTION_ORIGIN).map_err(|_| "Invalid update origin".to_owned())?;
        let cookies = ReqwestCookieStore::cookies(self.cookie_jar.as_ref(), &target)
            .ok_or_else(|| "Authentication is required for updates".to_owned())?;
        let value = cookies.to_str().map_err(|_| "Invalid update session".to_owned())?.to_owned();
        if value.is_empty() || value.len() > 16 * 1024 || value.chars().any(char::is_control) {
            return Err("Invalid update session".to_owned());
        }
        Ok(value)
    }

    pub fn download_scope(&self) -> Option<[u8; 32]> {
        let target = Url::parse(PRODUCTION_ORIGIN).ok()?;
        let cookies = ReqwestCookieStore::cookies(self.cookie_jar.as_ref(), &target)?;
        let session = cookies.to_str().ok()?.split(';').find_map(|pair| pair.trim().strip_prefix("session="))?;
        if session.is_empty() { return None; }
        let scope = session.rsplitn(3, '.').nth(2).filter(|value| !value.is_empty()).unwrap_or(session);
        Some(Sha256::digest(scope.as_bytes()).into())
    }

    pub fn download_response(&self, attachment_id: u64) -> Result<reqwest::blocking::Response, String> {
        if attachment_id == 0 || attachment_id > i64::MAX as u64 { return Err("Invalid attachment".to_owned()); }
        let response = self.client.get(format!("{PRODUCTION_ORIGIN}/api/attachments/{attachment_id}?download=1"))
            .send().map_err(|_| "Attachment is unavailable")?;
        // A full original is required. Never save a partial response or an error page.
        if response.status() != reqwest::StatusCode::OK
            || !response.headers().get("content-disposition").and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.to_ascii_lowercase().starts_with("attachment;")) {
            return Err("Attachment download was denied or incomplete".to_owned());
        }
        if response.headers().contains_key(reqwest::header::SET_COOKIE) { self.persist_cookies()?; }
        Ok(response)
    }

    pub fn new() -> Result<Arc<Self>, String> {
        let mut token = [0u8; 32];
        getrandom::fill(&mut token)
            .map_err(|error| format!("generate native API token: {error}"))?;
        let mut cache_secret = [0u8; 32];
        getrandom::fill(&mut cache_secret).map_err(|error| format!("generate media key: {error}"))?;
        let cookie_jar = Arc::new(CookieStoreMutex::new(CookieStore::new()));
        let client = Client::builder();
        #[cfg(test)]
        let client = client.no_proxy(); // loopback fixtures must not use the Windows system proxy
        let client = client
            .cookie_provider(cookie_jar.clone())
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .user_agent("Takt-Native/0.8")
            .build()
            .map_err(|error| format!("build native API client: {error}"))?;
        let sync_client = reqwest::Client::builder();
        #[cfg(test)]
        let sync_client = sync_client.no_proxy();
        let sync_client = sync_client
            .cookie_provider(cookie_jar.clone())
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(20))
            .user_agent("Takt-Native/0.8")
            .build()
            .map_err(|error| format!("build native sync client: {error}"))?;
        Ok(Arc::new(Self {
            token: URL_SAFE_NO_PAD.encode(token),
            client,
            sync_client,
            cookie_jar,
            cookie_path: Mutex::new(None),
            persistence_lock: Mutex::new(()),
            resource_cache: Mutex::new(ResourceCache::default()),
            resource_locks: Mutex::new(HashMap::new()),
            resource_cache_secret: Mutex::new(cache_secret),
            resource_cache_path: Mutex::new(None),
            disk_cache_lock: Mutex::new(()),
            disk_cache_sender: Mutex::new(None),
            preview_cache_sender: Mutex::new(None),
            cache_generation: AtomicU64::new(0),
        }))
    }

    pub fn configure_storage(self: &Arc<Self>, directory: &Path) -> Result<(), String> {
        fs::create_dir_all(directory)
            .map_err(|error| format!("create native session directory: {error}"))?;
        let path = directory.join("native-session-cookies.json");
        let loaded = match File::open(&path) {
            Ok(file) => cookie_store::serde::json::load_all(BufReader::new(file))
                .map_err(|error| format!("read native session: {error}"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // Recover snapshots stranded by the previous remove-then-rename
                // implementation. Never prefer a stale .next over an existing main file.
                match File::open(path.with_extension("json.next")) {
                    Ok(file) => cookie_store::serde::json::load_all(BufReader::new(file))
                        .map_err(|error| format!("recover native session: {error}"))?,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => CookieStore::new(),
                    Err(error) => return Err(format!("open recovery session: {error}")),
                }
            },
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
        // This app-private key survives cookie renewal and process restarts.
        // Account/session partitioning is derived separately below.
        let key_path = directory.join("media-cache.key");
        let secret: [u8; 32] = match fs::read(&key_path).ok().and_then(|bytes| bytes.try_into().ok()) {
            Some(secret) => secret,
            None => {
                let secret = *self.resource_cache_secret.lock().map_err(|_| "Media key lock is poisoned".to_owned())?;
                // A damaged disposable cache key must never prevent session restoration.
                let mut options = OpenOptions::new();
                options.write(true).create(true).truncate(true);
                #[cfg(unix)] {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let temporary = directory.join("media-cache.key.next");
                let saved = (|| -> Result<(), std::io::Error> {
                    let mut file = options.open(&temporary)?;
                    file.write_all(&secret)?; file.sync_all()?; drop(file);
                    if key_path.exists() { fs::remove_file(&key_path)?; }
                    fs::rename(&temporary, &key_path)
                })();
                if saved.is_err() {
                    let _ = fs::remove_file(&temporary);
                    *self.resource_cache_path.lock().map_err(|_| "Media path lock is poisoned".to_owned())? = None;
                }
                secret
            }
        };
        *self.resource_cache_secret.lock().map_err(|_| "Media key lock is poisoned".to_owned())? = secret;
        // Cache maintenance must not hold the Android launch screen. The disk
        // lock keeps this background pass ordered with the first media write.
        let cache_api = Arc::clone(self);
        let cache_directory = directory.join("media-cache");
        let _ = std::thread::Builder::new().name("takt-media-prune".into()).spawn(move || {
            let Ok(_disk) = cache_api.disk_cache_lock.lock() else { return; };
            Self::prune_disk_resources(&cache_directory);
        });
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
        let file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Native session directory is missing")?)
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
            .as_file()
            .sync_all()
            .map_err(|error| format!("sync native session: {error}"))?;
        // NamedTempFile::persist atomically replaces on Unix and Windows
        // (MoveFileExW(REPLACE_EXISTING)); the old snapshot survives failure.
        writer.into_inner().map_err(|error| format!("finish native session snapshot: {error}"))?
            .persist(&path)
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
                if key != TOKEN_QUERY && key != COMPLETE_MEDIA_QUERY {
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

    fn resource_lock(&self, key: &str) -> Result<Arc<Mutex<()>>, String> {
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

    fn bounded_media_range(request: &Request<Vec<u8>>, target: &Url, complete_media: bool) -> Option<String> {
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

    fn cached_resource(&self, key: &str) -> Option<CachedResource> {
        let mut cache = self.resource_cache.lock().ok()?;
        let resource = cache.entries.get(key)?.clone();
        if resource.expires_at <= SystemTime::now() {
            cache.entries.remove(key);
            cache.bytes = cache.bytes.saturating_sub(resource.body.len());
            cache.order.retain(|item| item != key);
            return None;
        }
        cache.order.retain(|item| item != key);
        cache.order.push_back(key.to_owned());
        Some(resource)
    }

    fn resource_max_age(headers: &[(String, Vec<u8>)]) -> u64 {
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

    fn load_disk_resource(&self, identity: &ResourceCacheIdentity) -> Option<CachedResource> {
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

    fn prune_disk_resources(directory: &Path) {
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
        self.store_disk_resource_at_generation(identity, resource, self.cache_generation.load(Ordering::Acquire));
    }

    fn queue_disk_resource(self: &Arc<Self>, identity: ResourceCacheIdentity, resource: CachedResource, generation: u64) {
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

    fn store_disk_resource_at_generation(&self, identity: &ResourceCacheIdentity, resource: &CachedResource, generation: u64) {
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

    fn clear_resource_cache(&self) {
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
            .body(Arc::try_unwrap(resource.body).unwrap_or_else(|shared| (*shared).clone()))
            .expect("cached native API response")
    }

    pub fn handle(self: &Arc<Self>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        self.handle_stream(request, None)
    }

    fn resource_cache_stats(&self) -> NativeCacheStats {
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

    fn authenticated_target(&self, request: &Request<Vec<u8>>) -> Result<Url, Response<Vec<u8>>> {
        let local_origin = self.cors_origin(request);
        if Self::supplied_token(request).as_deref() != Some(self.token.as_str()) {
            return Err(Self::response(StatusCode::UNAUTHORIZED, "Unauthorized", local_origin));
        }
        if local_origin.is_none() && !Self::local_referrer(request)
            && request.headers().get(TOKEN_HEADER).and_then(|value| value.to_str().ok()).is_some()
            && Self::supplied_query_token(request).as_deref() != Some(self.token.as_str()) {
            return Err(Self::response(StatusCode::FORBIDDEN, "Forbidden", None));
        }
        if request.body().len() > MAX_REQUEST_BYTES {
            return Err(Self::response(StatusCode::PAYLOAD_TOO_LARGE, "Request is too large", local_origin));
        }
        let incoming = Url::parse(&request.uri().to_string())
            .map_err(|_| Self::response(StatusCode::BAD_REQUEST, "Invalid URL", local_origin))?;
        Self::upstream_url(&incoming).map_err(|error| {
            let status = if error == "Not found" { StatusCode::NOT_FOUND } else { StatusCode::INTERNAL_SERVER_ERROR };
            Self::response(status, error, local_origin)
        })
    }

    fn transport_failure(error: &reqwest::Error, local_origin: Option<&str>) -> Response<Vec<u8>> {
        let kind = if error.is_timeout() { "timeout" } else if error.is_connect() { "connect" } else { "network" };
        let mut response = Self::response(StatusCode::BAD_GATEWAY, "Upstream unavailable", local_origin);
        response.headers_mut().insert("x-takt-transport-error", tauri::http::HeaderValue::from_static(kind));
        response
    }

    fn upstream_response(status: StatusCode, headers: &reqwest::header::HeaderMap, body: Vec<u8>, local_origin: Option<&str>) -> Response<Vec<u8>> {
        let mut response = Response::builder().status(status);
        for name in FORWARDED_RESPONSE_HEADERS {
            if let Some(value) = headers.get(*name) {
                if let Ok(value) = tauri::http::HeaderValue::from_bytes(value.as_bytes()) { response = response.header(*name, value); }
            }
        }
        if let Some(origin) = local_origin {
            response = response.header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true").header("vary", "origin");
        }
        response.header("x-content-type-options", "nosniff").body(body)
            .unwrap_or_else(|_| Self::response(StatusCode::INTERNAL_SERVER_ERROR, "Invalid upstream response", local_origin))
    }

    pub(crate) async fn handle_sync_read(self: &Arc<Self>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let target = match self.authenticated_target(&request) { Ok(target) => target, Err(response) => return response };
        self.send_sync_read(request, target).await
    }

    async fn send_sync_read(self: &Arc<Self>, request: Request<Vec<u8>>, target: Url) -> Response<Vec<u8>> {
        let local_origin = self.cors_origin(&request);
        let Some(timeout) = request_timeout(request.method(), target.path()) else {
            return Self::response(StatusCode::BAD_REQUEST, "Not a synchronization request", local_origin);
        };
        let mut upstream = self.sync_client.get(target).timeout(timeout);
        for name in FORWARDED_REQUEST_HEADERS {
            if let Some(value) = request.headers().get(*name) { upstream = upstream.header(*name, value); }
        }
        // This future owns the network request. Aborting its task drops both
        // the headers/body future and connection; no blocking worker survives.
        let mut upstream = match upstream.send().await {
            Ok(response) => response, Err(error) => return Self::transport_failure(&error, local_origin),
        };
        if upstream.content_length().is_some_and(|size| size > MAX_RESPONSE_BYTES as u64) {
            return Self::response(StatusCode::PAYLOAD_TOO_LARGE, "Response is too large", local_origin);
        }
        let status = upstream.status();
        let headers = upstream.headers().clone();
        if headers.contains_key(reqwest::header::SET_COOKIE) {
            let api = self.clone();
            if !matches!(tauri::async_runtime::spawn_blocking(move || api.persist_cookies()).await, Ok(Ok(()))) {
                return Self::response(StatusCode::INSUFFICIENT_STORAGE, "Could not persist native session", local_origin);
            }
        }
        let mut body = Vec::new();
        loop {
            match upstream.chunk().await {
                Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_RESPONSE_BYTES => body.extend_from_slice(&chunk),
                Ok(Some(_)) => return Self::response(StatusCode::PAYLOAD_TOO_LARGE, "Response is too large", local_origin),
                Ok(None) => break,
                Err(error) => return Self::transport_failure(&error, local_origin),
            }
        }
        Self::upstream_response(status, &headers, body, local_origin)
    }

    #[cfg(test)]
    pub(crate) async fn handle_test_sync_read(self: &Arc<Self>, request: Request<Vec<u8>>, origin: &str) -> Response<Vec<u8>> {
        let mut target = match self.authenticated_target(&request) { Ok(target) => target, Err(response) => return response };
        let origin = Url::parse(origin).unwrap();
        target.set_scheme(origin.scheme()).unwrap();
        target.set_host(origin.host_str()).unwrap();
        target.set_port(origin.port()).unwrap();
        self.send_sync_read(request, target).await
    }

    pub(crate) fn handle_stream(self: &Arc<Self>, request: Request<Vec<u8>>, body: Option<reqwest::blocking::Body>) -> Response<Vec<u8>> {
        let cache_generation = self.cache_generation.load(Ordering::Acquire);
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
                    "Content-Type, X-CSRF-Token, X-Takt-Device-Id, X-Takt-Device-Label, X-Takt-Device-Key, X-Takt-Features, X-Takt-Native-Token",
                )
                .header("access-control-max-age", "600")
                .header("vary", "origin")
                .body(Vec::new())
                .expect("static native API preflight response");
        }

        let target = match self.authenticated_target(&request) { Ok(target) => target, Err(response) => return response };

        let raw_uri = request.uri().to_string();
        let Ok(incoming_url) = Url::parse(&raw_uri) else {
            return Self::response(StatusCode::BAD_REQUEST, "Invalid URL", local_origin);
        };
        let complete_media = incoming_url
            .query_pairs()
            .any(|(key, value)| key == COMPLETE_MEDIA_QUERY && value == "1");

        let Ok(method) = Method::from_bytes(request.method().as_str().as_bytes()) else {
            return Self::response(
                StatusCode::METHOD_NOT_ALLOWED,
                "Invalid method",
                local_origin,
            );
        };
        let clears_resource_cache = method == Method::POST
            && matches!(target.path(), "/api/auth/logout" | "/api/cache/clear");
        // A complete macOS playback file must never reuse the cached first
        // range chunk that shares the same upstream URL after private query
        // parameters are stripped.
        let cache_identity = if complete_media {
            None
        } else {
            self.resource_cache_key(&request, &target, &method)
        };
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
        let bounded_range = Self::bounded_media_range(&request, &target, complete_media);
        let timeout = request_timeout(&method, target.path());
        let mut upstream = self.client.request(method, target);
        if let Some(timeout) = timeout {
            // A cancelled blocking reqwest call cannot be interrupted from the
            // WebView. Bound long polls close to the JS watchdog so broken
            // links cannot occupy all native request slots for five minutes.
            upstream = upstream.timeout(timeout);
        }
        for name in FORWARDED_REQUEST_HEADERS {
            if *name == "range" && bounded_range.is_some() { continue; }
            if let Some(value) = request.headers().get(*name) {
                if let (Ok(name), Ok(value)) = (
                    HeaderName::from_bytes(name.as_bytes()),
                    HeaderValue::from_bytes(value.as_bytes()),
                ) {
                    upstream = upstream.header(name, value);
                }
            }
        }
        if let Some(range) = bounded_range { upstream = upstream.header("range", range); }
        if let Some(body) = body {
            upstream = upstream.body(body);
        } else if !request.body().is_empty() {
            upstream = upstream.body(request.body().clone());
        }
        let mut upstream = match upstream.send() {
            Ok(response) => response,
            Err(error) => return Self::transport_failure(&error, local_origin),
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
        let cache_max_age = Self::resource_max_age(&cached_headers);
        if cache_max_age > 0 && cache_generation == self.cache_generation.load(Ordering::Acquire)
            && body.len() <= MAX_CACHED_RESOURCE_BYTES && matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT)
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
                    body: Arc::new(body.clone()),
                    expires_at: SystemTime::now() + Duration::from_secs(cache_max_age),
                };
                self.cache_resource(identity.id.clone(), resource.clone());
                self.queue_disk_resource(identity.clone(), resource, cache_generation);
            }
        }
        if clears_resource_cache && status.is_success() {
            self.clear_resource_cache();
        }
        Self::upstream_response(status, &upstream_headers, body, local_origin)
    }

    pub(crate) fn token(&self) -> String {
        self.token.clone()
    }
}

#[tauri::command]
pub fn native_transport_token(api: tauri::State<'_, Arc<NativeApi>>) -> String {
    api.token()
}

#[tauri::command]
pub fn native_cache_stats(api: tauri::State<'_, Arc<NativeApi>>) -> NativeCacheStats {
    api.resource_cache_stats()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn realtime_transport_is_bounded_without_shortening_other_requests() {
        assert_eq!(request_timeout(&Method::GET, "/api/events"), Some(Duration::from_secs(32)));
        for path in ["/api/state", "/api/session", "/api/version", "/api/chats/42/messages"] {
            assert_eq!(request_timeout(&Method::GET, path), Some(Duration::from_secs(20)), "{path} must not retain a suspended request for five minutes");
            assert_eq!(request_timeout(&Method::POST, path), None);
        }
        for path in ["/api/attachments/42", "/api/users/7/avatar", "/api/chats/42/attachments", "/api/chats/42/messages/download"] {
            assert_eq!(request_timeout(&Method::GET, path), None, "media and unrelated APIs preserve their existing deadline");
        }
        assert_eq!(request_timeout(&Method::POST, "/api/events"), None);
        assert!(cancellable_sync_read("GET", "/api/chats/42/messages?after=7"));
        assert!(!cancellable_sync_read("POST", "/api/chats/42/messages"));
        assert!(!cancellable_sync_read("GET", "/api/attachments/42?__takt_native_complete=1"));
    }

    #[test]
    fn cancellable_reads_reuse_token_and_origin_validation_without_media_or_mutation_access() {
        let api = NativeApi::new().unwrap();
        for (method, path, origin, token, expected) in [
            ("GET", "/api/state", "https://tauri.localhost", "invalid".to_owned(), StatusCode::UNAUTHORIZED),
            ("GET", "/api/state", "https://untrusted.example", api.token(), StatusCode::FORBIDDEN),
            ("GET", "/private", "https://tauri.localhost", api.token(), StatusCode::NOT_FOUND),
            ("GET", "/api/attachments/42", "https://tauri.localhost", api.token(), StatusCode::BAD_REQUEST),
            ("POST", "/api/state", "https://tauri.localhost", api.token(), StatusCode::BAD_REQUEST),
        ] {
            let request = Request::builder().method(method).uri(format!("https://takt-api.localhost{path}"))
                .header("origin", origin).header(TOKEN_HEADER, token).body(Vec::new()).unwrap();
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
                connection.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut headers = Vec::new(); let mut byte = [0];
                while !headers.ends_with(b"\r\n\r\n") {
                    assert_eq!(connection.read(&mut byte).unwrap(), 1); headers.push(byte[0]);
                }
                captured.push(String::from_utf8(headers).unwrap().to_ascii_lowercase());
                let cookie = if index == 0 { "Set-Cookie: session=renewed; Path=/; HttpOnly\r\n" } else { "" };
                connection.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Type: application/json\r\nConnection: close\r\n{cookie}\r\n{{}}").as_bytes()).unwrap();
            }
            captured
        });
        let directory = tempfile::tempdir().unwrap();
        let api = NativeApi::new().unwrap();
        api.configure_storage(directory.path()).unwrap();
        api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse("session=original; Path=/; HttpOnly").unwrap().into_owned()].into_iter(), &target,
        );
        let request = Request::builder().uri("https://takt-api.localhost/api/state")
            .header("origin", "https://tauri.localhost").header(TOKEN_HEADER, api.token())
            .header("x-takt-device-id", "test-device").body(Vec::new()).unwrap();
        assert_eq!(tauri::async_runtime::block_on(api.handle_test_sync_read(request, &origin)).status(), StatusCode::OK);
        assert_eq!(api.client.get(&origin).send().unwrap().status(), StatusCode::OK);
        let captured = server.join().unwrap();
        assert!(captured[0].contains("cookie: session=original"));
        assert!(captured[1].contains("cookie: session=renewed"));
        assert!(captured[0].contains("x-takt-device-id: test-device"));
        assert!(!captured[0].contains(TOKEN_HEADER), "the per-launch token never leaves the native process");
        let restored = NativeApi::new().unwrap();
        restored.configure_storage(directory.path()).unwrap();
        assert_eq!(ReqwestCookieStore::cookies(restored.cookie_jar.as_ref(), &target).unwrap().to_str().unwrap(), "session=renewed");
    }

    #[test]
    fn restart_restores_session_cookie_but_rotates_process_transport_token() {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).unwrap();
        let directory = std::env::temp_dir().join(format!("takt-session-test-{}", URL_SAFE_NO_PAD.encode(random)));
        let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
        let original = NativeApi::new().unwrap();
        original.configure_storage(&directory).unwrap();
        original.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse("session=account.csrf.signature; Path=/; HttpOnly; Secure").unwrap().into_owned()].into_iter(), &target,
        );
        original.persist_cookies().unwrap();
        let scope = original.download_scope();
        let token = original.token();
        drop(original);
        let restored = NativeApi::new().unwrap();
        restored.configure_storage(&directory).unwrap();
        assert_eq!(restored.download_scope(), scope);
        assert_eq!(ReqwestCookieStore::cookies(restored.cookie_jar.as_ref(), &target).unwrap().to_str().unwrap(), "session=account.csrf.signature");
        assert_ne!(restored.token(), token);
        restored.cookie_jar.lock().unwrap().clear();
        restored.persist_cookies().unwrap();
        drop(restored);
        let logged_out = NativeApi::new().unwrap();
        logged_out.configure_storage(&directory).unwrap();
        assert!(logged_out.download_scope().is_none());
        drop(logged_out);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn downloads_follow_the_authenticated_session_without_cancelling_cookie_renewals() {
        let api = NativeApi::new().unwrap();
        let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
        assert!(api.download_scope().is_none());
        let set_cookie = |value: &str| api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse(format!("session={value}; Path=/; HttpOnly; Secure")).unwrap().into_owned()].into_iter(), &target,
        );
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
                assert!(response.headers().get("access-control-allow-headers").unwrap()
                    .to_str().unwrap().contains("X-Takt-Features"));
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
    fn resource_cache_survives_session_renewal_and_remains_account_scoped() {
        let api = NativeApi::new().unwrap();
        let target = Url::parse("https://151.243.181.177/api/attachments/7").unwrap();
        let request = Request::builder().uri("takt-api://localhost/api/attachments/7").body(Vec::new()).unwrap();
        let set_cookie = |value: &str| api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse(format!("session={value}; Path=/; Secure")).unwrap().into_owned()].into_iter(), &target);
        set_cookie("account-and-csrf.dGltZTE.c2lnbmF0dXJlMQ");
        let first = api.resource_cache_key(&request, &target, &Method::GET).unwrap();
        set_cookie("account-and-csrf.dGltZTI.c2lnbmF0dXJlMg");
        let renewed = api.resource_cache_key(&request, &target, &Method::GET).unwrap();
        assert_eq!(first, renewed, "renewing expiry must retain the cached file and encryption key");
        set_cookie("different-account.dGltZTI.c2lnbmF0dXJlMg");
        assert_ne!(first, api.resource_cache_key(&request, &target, &Method::GET).unwrap());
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
            body: Arc::new(b"private-image".to_vec()),
            expires_at: SystemTime::now() + Duration::from_secs(3600),
        };
        api.cache_resource(
            first_key.id.clone(),
            private_resource.clone(),
        );
        api.store_disk_resource(&first_key, &private_resource);
        assert_eq!(api.cached_resource(&first_key.id).unwrap().body.as_slice(), b"private-image");
        assert_eq!(api.load_disk_resource(&first_key).unwrap().body.as_slice(), b"private-image");
        assert!(Arc::ptr_eq(&private_resource.body, &api.cached_resource(&first_key.id).unwrap().body));
        api.persist_cookies().unwrap();
        let restarted = NativeApi::new().unwrap();
        restarted.configure_storage(&directory).unwrap();
        assert_eq!(first_key, restarted.resource_cache_key(&incoming, &target, &Method::GET).unwrap());
        assert_eq!(restarted.load_disk_resource(&first_key).unwrap().body.as_slice(), b"private-image");
        let encrypted = fs::read(api.resource_cache_file(&first_key).unwrap()).unwrap();
        assert!(!encrypted.windows(b"private-image".len()).any(|value| value == b"private-image"));
        let old_generation = api.cache_generation.load(Ordering::Acquire);
        api.clear_resource_cache();
        assert!(api.cached_resource(&first_key.id).is_none());
        assert_eq!(first_key, api.resource_cache_key(&incoming, &target, &Method::GET).unwrap(), "clearing cached media must preserve authentication");
        api.store_disk_resource_at_generation(&first_key, &private_resource, old_generation);
        assert!(api.load_disk_resource(&first_key).is_none(), "logout invalidates queued disk writes");
        let disk_guard = api.disk_cache_lock.lock().unwrap();
        api.queue_disk_resource(first_key.clone(), private_resource.clone(), api.cache_generation.load(Ordering::Acquire));
        // Enqueuing completes while the disk writer is blocked.
        drop(disk_guard);
        for _ in 0..200 {
            if api.resource_cache_file(&first_key).unwrap().exists() { break; }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(api.load_disk_resource(&first_key).unwrap().body.as_slice(), b"private-image");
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
        File::options().write(true).open(&stale).unwrap().set_times(
            fs::FileTimes::new().set_modified(SystemTime::now() - MAX_DISK_RESOURCE_CACHE_AGE - Duration::from_secs(1))
        ).unwrap();
        for index in 0..=MAX_DISK_RESOURCE_CACHE_ENTRIES {
            fs::write(cache.join(format!("{index:03}.bin")), [index as u8]).unwrap();
        }
        let api = NativeApi::new().unwrap();
        api.configure_storage(&directory).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < deadline
            && (stale.exists() || fs::read_dir(&cache).unwrap().count() > MAX_DISK_RESOURCE_CACHE_ENTRIES)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!stale.exists());
        assert!(fs::read_dir(&cache).unwrap().count() <= MAX_DISK_RESOURCE_CACHE_ENTRIES);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn media_ranges_are_bounded_without_changing_explicit_ranges_or_downloads() {
        let target = Url::parse("https://151.243.181.177/api/attachments/7").unwrap();
        let request = |range| Request::builder().header("range", range).body(Vec::new()).unwrap();
        assert_eq!(NativeApi::bounded_media_range(&request("bytes=0-"), &target, false).as_deref(), Some("bytes=0-2097151"));
        assert_eq!(NativeApi::bounded_media_range(&request("bytes=4194304-"), &target, false).as_deref(), Some("bytes=4194304-6291455"));
        for range in ["bytes=0-1023", "bytes=-512", "bytes=0-1,4-5", "bytes=18446744073709551615-"] {
            assert!(NativeApi::bounded_media_range(&request(range), &target, false).is_none());
        }
        let download = Url::parse("https://151.243.181.177/api/attachments/7?download=1").unwrap();
        assert!(NativeApi::bounded_media_range(&request("bytes=0-"), &download, false).is_none());
        let playback = Url::parse("https://151.243.181.177/api/attachments/7?playback=1").unwrap();
        let initial = Request::builder().body(Vec::new()).unwrap();
        assert_eq!(NativeApi::bounded_media_range(&initial, &playback, false).as_deref(), Some("bytes=0-2097151"));
        assert!(NativeApi::bounded_media_range(&initial, &playback, true).is_none());
        for mode in ["original", "compat", "full"] {
            let video = Url::parse(&format!("https://151.243.181.177/api/attachments/7?playback={mode}")).unwrap();
            assert_eq!(NativeApi::bounded_media_range(&initial, &video, false).as_deref(), Some("bytes=0-2097151"));
            assert!(NativeApi::bounded_media_range(&initial, &video, true).is_none());
        }
        assert_eq!(NativeApi::resource_max_age(&[("cache-control".into(), b"private, max-age=60".to_vec())]), 60);
        assert_eq!(NativeApi::resource_max_age(&[("cache-control".into(), b"no-store".to_vec())]), 0);
    }

    #[test]
    fn private_previews_survive_an_overnight_restart_but_respect_server_expiry() {
        let directory = tempfile::tempdir().unwrap();
        let api = NativeApi::new().unwrap();
        api.configure_storage(directory.path()).unwrap();
        let identity = ResourceCacheIdentity { id: "overnight-preview".into(), encryption_key: [9; 32] };
        let resource = CachedResource {
            status: StatusCode::OK,
            headers: vec![("cache-control".into(), b"private, max-age=86400".to_vec())],
            body: Arc::new(b"private-preview".to_vec()),
            expires_at: SystemTime::now() + Duration::from_secs(86400),
        };
        api.store_disk_resource(&identity, &resource);
        let path = api.resource_cache_file(&identity).unwrap();
        File::options().write(true).open(&path).unwrap().set_times(std::fs::FileTimes::new()
            .set_modified(SystemTime::now() - Duration::from_secs(12 * 3600))).unwrap();
        NativeApi::prune_disk_resources(path.parent().unwrap());
        let restarted = NativeApi::new().unwrap();
        restarted.configure_storage(directory.path()).unwrap();
        assert_eq!(restarted.load_disk_resource(&identity).unwrap().body.as_slice(), b"private-preview");
        File::options().write(true).open(&path).unwrap().set_times(std::fs::FileTimes::new()
            .set_modified(SystemTime::now() - Duration::from_secs(25 * 3600))).unwrap();
        assert!(restarted.load_disk_resource(&identity).is_none());
        assert_eq!(NativeApi::resource_max_age(&[("cache-control".into(), b"private, max-age=60".to_vec())]), 60);
        assert_eq!(NativeApi::resource_max_age(&[("cache-control".into(), b"no-store, max-age=86400".to_vec())]), 0);
        assert_eq!(NativeApi::resource_max_age(&[("cache-control".into(), b"max-age=999999999".to_vec())]), 86400);
    }

    #[test]
    fn recovers_legacy_interrupted_rotation_without_resurrecting_logged_out_session() {
        let directory = tempfile::tempdir().unwrap();
        let target = Url::parse(PRODUCTION_ORIGIN).unwrap();
        let api = NativeApi::new().unwrap();
        api.configure_storage(directory.path()).unwrap();
        api.cookie_jar.lock().unwrap().store_response_cookies(
            vec![reqwest_cookie_store::RawCookie::parse("session=saved; Path=/; Secure").unwrap().into_owned()].into_iter(), &target,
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
            vec![reqwest_cookie_store::RawCookie::parse("session=previous; Path=/; Secure").unwrap().into_owned()].into_iter(), &target,
        );
        api.persist_cookies().unwrap();
        let path = directory.path().join("native-session-cookies.json");
        let before = fs::read(&path).unwrap();
        let held = OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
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
        let identities: Vec<_> = (0..16).map(|index| ResourceCacheIdentity {
            id: format!("visible-preview-{index}"), encryption_key: [7; 32],
        }).collect();
        let resource = CachedResource {
            status: StatusCode::OK,
            headers: vec![("cache-control".into(), b"private, max-age=86400".to_vec())],
            body: Arc::new(vec![42; 1024]),
            expires_at: SystemTime::now() + Duration::from_secs(86400),
        };
        let disk = api.disk_cache_lock.lock().unwrap();
        for identity in &identities {
            api.queue_disk_resource(identity.clone(), resource.clone(), api.cache_generation.load(Ordering::Acquire));
        }
        drop(disk);
        for _ in 0..300 {
            if identities.iter().all(|key| api.resource_cache_file(key).unwrap().is_file()) { break; }
            std::thread::sleep(Duration::from_millis(10));
        }
        for identity in &identities {
            assert_eq!(api.load_disk_resource(identity).unwrap().body.as_slice(), resource.body.as_slice());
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
