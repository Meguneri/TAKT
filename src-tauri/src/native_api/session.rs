//! Restore and atomically persist authentication independently of disposable media.

use super::{NativeApi, PRODUCTION_ORIGIN};
use reqwest::{cookie::CookieStore as ReqwestCookieStore, Url};
use reqwest_cookie_store::CookieStore;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufReader, BufWriter, Write},
    path::Path,
    sync::Arc,
};

// Flask signs payload.timestamp.signature. Only the final two components
// change on renewal. Keep the payload (including the random login CSRF token)
// for both downloads and the cache so a new login gets a different partition.
pub(super) fn session_partition(cookies: &str) -> Option<&str> {
    let session = cookies
        .split(';')
        .find_map(|pair| pair.trim().strip_prefix("session="))?;
    if session.is_empty() {
        return None;
    }
    Some(
        session
            .rsplitn(3, '.')
            .nth(2)
            .filter(|value| !value.is_empty())
            .unwrap_or(session),
    )
}

impl NativeApi {
    pub fn session_cookie_header(&self) -> Result<String, String> {
        let target =
            Url::parse(PRODUCTION_ORIGIN).map_err(|_| "Invalid update origin".to_owned())?;
        let cookies = ReqwestCookieStore::cookies(self.cookie_jar.as_ref(), &target)
            .ok_or_else(|| "Authentication is required for updates".to_owned())?;
        let value = cookies
            .to_str()
            .map_err(|_| "Invalid update session".to_owned())?
            .to_owned();
        if value.is_empty() || value.len() > 16 * 1024 || value.chars().any(char::is_control) {
            return Err("Invalid update session".to_owned());
        }
        Ok(value)
    }

    pub fn download_scope(&self) -> Option<[u8; 32]> {
        let target = Url::parse(PRODUCTION_ORIGIN).ok()?;
        let cookies = ReqwestCookieStore::cookies(self.cookie_jar.as_ref(), &target)?;
        let scope = session_partition(cookies.to_str().ok()?)?;
        Some(Sha256::digest(scope.as_bytes()).into())
    }

    pub fn download_response(
        &self,
        attachment_id: u64,
    ) -> Result<reqwest::blocking::Response, String> {
        if attachment_id == 0 || attachment_id > i64::MAX as u64 {
            return Err("Invalid attachment".to_owned());
        }
        self.original_response(&format!("/api/attachments/{attachment_id}?download=1"))
    }

    pub fn wallpaper_response(&self, ticket: &str) -> Result<reqwest::blocking::Response, String> {
        if ticket.is_empty()
            || ticket.len() > 3072
            || matches!(ticket, "." | "..")
            || !ticket.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        {
            return Err("Invalid wallpaper ticket".to_owned());
        }
        self.original_response(&format!("/api/appearance/aestryon/original/{ticket}"))
    }

    fn original_response(&self, path: &str) -> Result<reqwest::blocking::Response, String> {
        let response = self
            .client
            .get(format!("{PRODUCTION_ORIGIN}{path}"))
            .send()
            .map_err(|_| "Attachment is unavailable")?;
        // A full original is required. Never save a partial response or an error page.
        if response.status() != reqwest::StatusCode::OK
            || !response
                .headers()
                .get("content-disposition")
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.to_ascii_lowercase().starts_with("attachment;"))
        {
            return Err("Attachment download was denied or incomplete".to_owned());
        }
        if response.headers().contains_key(reqwest::header::SET_COOKIE) {
            self.persist_cookies()?;
        }
        Ok(response)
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
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        CookieStore::new()
                    }
                    Err(error) => return Err(format!("open recovery session: {error}")),
                }
            }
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
        let secret: [u8; 32] = match fs::read(&key_path)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
        {
            Some(secret) => secret,
            None => {
                let secret = *self
                    .resource_cache_secret
                    .lock()
                    .map_err(|_| "Media key lock is poisoned".to_owned())?;
                // A damaged disposable cache key must never prevent session restoration.
                let mut options = OpenOptions::new();
                options.write(true).create(true).truncate(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let temporary = directory.join("media-cache.key.next");
                let saved = (|| -> Result<(), std::io::Error> {
                    let mut file = options.open(&temporary)?;
                    file.write_all(&secret)?;
                    file.sync_all()?;
                    drop(file);
                    if key_path.exists() {
                        fs::remove_file(&key_path)?;
                    }
                    fs::rename(&temporary, &key_path)
                })();
                if saved.is_err() {
                    let _ = fs::remove_file(&temporary);
                    *self
                        .resource_cache_path
                        .lock()
                        .map_err(|_| "Media path lock is poisoned".to_owned())? = None;
                }
                secret
            }
        };
        *self
            .resource_cache_secret
            .lock()
            .map_err(|_| "Media key lock is poisoned".to_owned())? = secret;
        // Cache maintenance must not hold the Android launch screen. The disk
        // lock keeps this background pass ordered with the first media write.
        let cache_api = Arc::clone(self);
        let cache_directory = directory.join("media-cache");
        let _prune = std::thread::Builder::new()
            .name("takt-media-prune".into())
            .spawn(move || {
                let Ok(mut budget) = cache_api.disk_cache_lock.lock() else {
                    return;
                };
                *budget = Self::prune_disk_resources(&cache_directory);
            });
        #[cfg(test)]
        {
            *self.startup_prune.lock().unwrap() = Some(_prune.expect("start media pruning"));
        }
        Ok(())
    }

    pub(super) fn persist_cookies(&self) -> Result<(), String> {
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
        let file = tempfile::NamedTempFile::new_in(
            path.parent().ok_or("Native session directory is missing")?,
        )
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
        writer
            .into_inner()
            .map_err(|error| format!("finish native session snapshot: {error}"))?
            .persist(&path)
            .map_err(|error| format!("install native session: {error}"))?;
        if let Some(directory) = path.parent() {
            if let Ok(directory) = File::open(directory) {
                let _ = directory.sync_all();
            }
        }
        Ok(())
    }
}
