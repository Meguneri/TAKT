//! Native API entry points shared by WebView requests, IPC and downloads.
//! Session persistence, WebView policy, networking and media storage have
//! separate owners. Both HTTP clients deliberately use the same cookie jar.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{blocking::Client, redirect::Policy};
use reqwest_cookie_store::{CookieStore, CookieStoreMutex};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{atomic::AtomicU64, mpsc::SyncSender, Arc, Mutex, Weak},
    time::{Duration, SystemTime},
};
use tauri::http::StatusCode;

mod media_disk;
mod protocol;
mod session;
mod transport;
pub(crate) use protocol::cancellable_sync_read;
#[path = "native_resource_cache.rs"]
mod resource_cache;

const PRODUCTION_ORIGIN: &str = "https://151.243.181.177";
const MAX_REQUEST_BYTES: usize = 105 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 110 * 1024 * 1024;
const MAX_CACHED_RESOURCE_BYTES: usize = 32 * 1024 * 1024;
const MAX_RESOURCE_CACHE_BYTES: usize = 32 * 1024 * 1024;
const MAX_RESOURCE_CACHE_ENTRIES: usize = 64;
const MAX_DISK_RESOURCE_CACHE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DISK_RESOURCE_CACHE_ENTRIES: usize = 512;
const MAX_DISK_RESOURCE_CACHE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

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
    disk_cache_lock: Mutex<Option<media_disk::DiskBudget>>,
    #[cfg(test)]
    startup_prune: Mutex<Option<std::thread::JoinHandle<()>>>,
    disk_cache_sender: Mutex<Option<SyncSender<(ResourceCacheIdentity, CachedResource, u64)>>>,
    preview_cache_sender: Mutex<Option<SyncSender<(ResourceCacheIdentity, CachedResource, u64)>>>,
    cache_generation: AtomicU64,
}

impl NativeApi {
    pub fn new() -> Result<Arc<Self>, String> {
        let mut token = [0u8; 32];
        getrandom::fill(&mut token)
            .map_err(|error| format!("generate native API token: {error}"))?;
        let mut cache_secret = [0u8; 32];
        getrandom::fill(&mut cache_secret)
            .map_err(|error| format!("generate media key: {error}"))?;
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
            disk_cache_lock: Mutex::new(None),
            #[cfg(test)]
            startup_prune: Mutex::new(None),
            disk_cache_sender: Mutex::new(None),
            preview_cache_sender: Mutex::new(None),
            cache_generation: AtomicU64::new(0),
        }))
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
mod regressions;

#[cfg(test)]
mod tests;
