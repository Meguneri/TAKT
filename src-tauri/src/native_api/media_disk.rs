//! Authenticated media files on disk, background writes and bounded pruning.
//! TKMEDIA1 uses a fixed prefix, encrypted status/headers/body and a 16-byte tag.

use super::{
    CachedResource, NativeApi, ResourceCacheIdentity, MAX_CACHED_RESOURCE_BYTES,
    MAX_DISK_RESOURCE_CACHE_AGE, MAX_DISK_RESOURCE_CACHE_BYTES, MAX_DISK_RESOURCE_CACHE_ENTRIES,
};
use aes_gcm::{aead::AeadInPlace, Aes256Gcm, KeyInit, Nonce, Tag};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::Ordering, mpsc::sync_channel, Arc},
    time::{Duration, Instant, SystemTime},
};
use tauri::http::StatusCode;

const RESOURCE_CACHE_MAGIC: &[u8; 8] = b"TKMEDIA1";
const RESOURCE_CACHE_NONCE_BYTES: usize = 12;

const MAX_MEDIA_FILE_BYTES: usize = MAX_CACHED_RESOURCE_BYTES + 64 * 1024;

// Share one directory scan between consecutive preview writes. The disk
// mutex serializes both writers. Count overwrites as new files, so our
// estimate only overstates usage. Exact statistics still come from the disk.
pub(super) struct DiskBudget {
    directory: PathBuf,
    directory_modified: SystemTime,
    valid_until: Instant,
    entries_left: usize,
    bytes_left: u64,
}

impl DiskBudget {
    fn reserve(&mut self, directory: &Path, bytes: u64) -> bool {
        if self.directory != directory
            || self.entries_left == 0
            || self.bytes_left < bytes
            || Instant::now() >= self.valid_until
            || fs::metadata(directory).and_then(|m| m.modified()).ok()
                != Some(self.directory_modified)
        {
            return false;
        }
        self.entries_left -= 1;
        self.bytes_left -= bytes;
        true
    }
}

#[test]
fn authenticated_decryption_reuses_the_input_allocation() {
    let identity = ResourceCacheIdentity {
        id: "preview".into(),
        encryption_key: [44; 32],
    };
    let resource = CachedResource {
        status: StatusCode::OK,
        headers: vec![("content-type".into(), b"image/webp".to_vec())],
        body: Arc::new(vec![0x32; 65_536]),
        expires_at: SystemTime::now() + Duration::from_secs(60),
    };
    let encrypted = NativeApi::encode_disk_resource(&identity, &resource).unwrap();
    let allocation = encrypted.as_ptr();
    let decoded = NativeApi::decode_disk_resource(&identity, encrypted).unwrap();
    assert_eq!(decoded.body.as_ptr(), allocation);
    assert_eq!(decoded.body, resource.body);
    assert_eq!(decoded.headers, resource.headers);
    assert_eq!(decoded.status, resource.status);
}

impl NativeApi {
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
        let mut output = Vec::with_capacity(prefix + 6 + headers.len() + resource.body.len() + 16);
        output.extend_from_slice(RESOURCE_CACHE_MAGIC);
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&resource.status.as_u16().to_be_bytes());
        output.extend_from_slice(&(headers.len() as u32).to_be_bytes());
        output.extend_from_slice(&headers);
        output.extend_from_slice(&resource.body);
        // Preserve the file format while encrypting the single output buffer.
        let tag = cipher
            .encrypt_in_place_detached(
                Nonce::from_slice(&nonce),
                identity.id.as_bytes(),
                &mut output[prefix..],
            )
            .map_err(|_| "Encrypt native media cache failed".to_owned())?;
        output.extend_from_slice(&tag);
        Ok(output)
    }

    // The encrypted input is exclusively owned here. Authenticate and decrypt
    // it in place so that a large preview never requires a second full buffer.
    fn decode_disk_resource(
        identity: &ResourceCacheIdentity,
        mut bytes: Vec<u8>,
    ) -> Result<CachedResource, String> {
        let prefix = RESOURCE_CACHE_MAGIC.len() + RESOURCE_CACHE_NONCE_BYTES;
        if bytes.len() < prefix + 16
            || bytes.len() > MAX_MEDIA_FILE_BYTES
            || !bytes.starts_with(RESOURCE_CACHE_MAGIC)
        {
            return Err("Invalid native media-cache file".to_owned());
        }
        let cipher = Aes256Gcm::new_from_slice(&identity.encryption_key)
            .map_err(|_| "Invalid native media-cache key".to_owned())?;
        let (header, ciphertext) = bytes.split_at_mut(prefix);
        let (plaintext, tag) = ciphertext.split_at_mut(ciphertext.len() - 16);
        cipher
            .decrypt_in_place_detached(
                Nonce::from_slice(&header[RESOURCE_CACHE_MAGIC.len()..]),
                identity.id.as_bytes(),
                plaintext,
                Tag::from_slice(tag),
            )
            .map_err(|_| "Native media cache could not be authenticated".to_owned())?;
        if plaintext.len() < 6 {
            return Err("Invalid native media-cache payload".to_owned());
        }
        let status = StatusCode::from_u16(u16::from_be_bytes([plaintext[0], plaintext[1]]))
            .map_err(|_| "Invalid native media-cache status".to_owned())?;
        let header_bytes =
            u32::from_be_bytes([plaintext[2], plaintext[3], plaintext[4], plaintext[5]]) as usize;
        if header_bytes > 64 * 1024 || 6 + header_bytes > plaintext.len() {
            return Err("Invalid native media-cache headers".to_owned());
        }
        let headers = serde_json::from_slice(&plaintext[6..6 + header_bytes])
            .map_err(|error| format!("read native media headers: {error}"))?;
        let body_start = prefix + 6 + header_bytes;
        let body_end = bytes.len() - 16;
        if body_end - body_start > MAX_CACHED_RESOURCE_BYTES {
            return Err("Invalid native media-cache body".into());
        }
        bytes.copy_within(body_start..body_end, 0);
        bytes.truncate(body_end - body_start);
        Ok(CachedResource {
            status,
            headers,
            body: Arc::new(bytes),
            expires_at: SystemTime::now() + Duration::from_secs(3600),
        })
    }

    pub(super) fn load_disk_resource(
        &self,
        identity: &ResourceCacheIdentity,
    ) -> Option<CachedResource> {
        let path = self.resource_cache_file(identity)?;
        let file = File::open(&path).ok()?;
        let meta = file.metadata().ok()?;
        let modified = meta.modified().ok()?;
        if meta.len() > MAX_MEDIA_FILE_BYTES as u64 {
            drop(file);
            let _ = fs::remove_file(path);
            return None;
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize + 1);
        file.take(MAX_MEDIA_FILE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        match Self::decode_disk_resource(identity, bytes) {
            Ok(mut resource) => {
                let age = Self::resource_max_age(&resource.headers);
                resource.expires_at = modified + Duration::from_secs(age);
                if resource.expires_at <= SystemTime::now() {
                    let _ = fs::remove_file(path);
                    return None;
                }
                Some(resource)
            }
            Err(_) => {
                let _ = fs::remove_file(path);
                None
            }
        }
    }

    pub(super) fn prune_disk_resources(directory: &Path) -> Option<DiskBudget> {
        let start = Instant::now();
        let now = SystemTime::now();
        let mut reuse_for = Duration::from_secs(1);
        let mut files = Vec::new();
        let mut complete = true;
        let mut bytes = 0u64;
        for entry in fs::read_dir(directory).ok()? {
            let Ok(entry) = entry else {
                complete = false;
                continue;
            };
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("bin") {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                complete = false;
                continue;
            };
            let modified = metadata.modified().ok();
            if let Some(age) = modified.and_then(|value| now.duration_since(value).ok()) {
                if age > MAX_DISK_RESOURCE_CACHE_AGE && fs::remove_file(&path).is_ok() {
                    continue;
                }
                reuse_for = reuse_for.min(MAX_DISK_RESOURCE_CACHE_AGE.saturating_sub(age));
            }
            bytes = bytes.saturating_add(metadata.len());
            files.push((modified, metadata.len(), path));
        }
        let mut remaining = files.len();
        if remaining > MAX_DISK_RESOURCE_CACHE_ENTRIES || bytes > MAX_DISK_RESOURCE_CACHE_BYTES {
            files.sort_by_key(|(modified, _, _)| *modified);
            for (_, size, path) in files {
                if remaining <= MAX_DISK_RESOURCE_CACHE_ENTRIES
                    && bytes <= MAX_DISK_RESOURCE_CACHE_BYTES
                {
                    break;
                }
                if fs::remove_file(path).is_ok() {
                    remaining -= 1;
                    bytes = bytes.saturating_sub(size);
                }
            }
        }
        if !complete {
            return None;
        }
        Some(DiskBudget {
            directory: directory.to_owned(),
            directory_modified: fs::metadata(directory).ok()?.modified().ok()?,
            valid_until: start + reuse_for,
            entries_left: MAX_DISK_RESOURCE_CACHE_ENTRIES.saturating_sub(remaining),
            bytes_left: MAX_DISK_RESOURCE_CACHE_BYTES.saturating_sub(bytes),
        })
    }

    #[cfg(test)]
    pub(super) fn store_disk_resource(
        &self,
        identity: &ResourceCacheIdentity,
        resource: &CachedResource,
    ) {
        self.store_disk_resource_at_generation(
            identity,
            resource,
            self.cache_generation.load(Ordering::Acquire),
        );
    }

    pub(super) fn queue_disk_resource(
        self: &Arc<Self>,
        identity: ResourceCacheIdentity,
        resource: CachedResource,
        generation: u64,
    ) {
        // A burst of tiny avatars/posters must not be discarded behind two
        // large video writes. The additional queue retains at most 8 MiB and
        // shares immutable buffers; the original large-resource bound remains.
        let small = resource.body.len() <= 512 * 1024;
        let queue = if small {
            &self.preview_cache_sender
        } else {
            &self.disk_cache_sender
        };
        let Ok(mut sender) = queue.lock() else {
            return;
        };
        if sender.is_none() {
            let (tx, rx) = sync_channel::<(ResourceCacheIdentity, CachedResource, u64)>(if small {
                16
            } else {
                2
            });
            let api = Arc::downgrade(self);
            if std::thread::Builder::new()
                .name("takt-media-cache".into())
                .spawn(move || {
                    while let Ok((identity, resource, generation)) = rx.recv() {
                        let Some(api) = api.upgrade() else {
                            break;
                        };
                        api.store_disk_resource_at_generation(&identity, &resource, generation);
                    }
                })
                .is_err()
            {
                return;
            }
            *sender = Some(tx);
        }
        // Disk persistence is best effort. A full queue must not delay playback.
        let _ = sender
            .as_ref()
            .unwrap()
            .try_send((identity, resource, generation));
    }

    pub(super) fn store_disk_resource_at_generation(
        &self,
        identity: &ResourceCacheIdentity,
        resource: &CachedResource,
        generation: u64,
    ) {
        // Skip stale queued writes before doing AES work. Check once more
        // after taking the disk lock, since logout may run during encryption.
        if generation != self.cache_generation.load(Ordering::Acquire)
            || resource.body.len() > MAX_CACHED_RESOURCE_BYTES
        {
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
        let Ok(mut budget) = self.disk_cache_lock.lock() else {
            return;
        };
        if generation != self.cache_generation.load(Ordering::Acquire) {
            return;
        }
        let reserved = budget
            .as_mut()
            .is_some_and(|space| space.reserve(directory, bytes.len() as u64));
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
        if reserved {
            if let (Some(space), Ok(stamp)) = (
                budget.as_mut(),
                fs::metadata(directory).and_then(|m| m.modified()),
            ) {
                space.directory_modified = stamp;
                return;
            }
        }
        *budget = Self::prune_disk_resources(directory);
    }
}
