//! Explicit attachment downloads never pass a whole file through the WebView.
use crate::native_api::NativeApi;
use serde::Serialize;
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use tauri::Manager;

const DOWNLOAD_LIMIT: u64 = 100 * 1024 * 1024;
const BUFFER_BYTES: usize = 64 * 1024;
static ACTIVE_DOWNLOADS: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    file_name: String,
    mime: String,
    handoff_id: Option<String>,
}

fn safe_file_name(value: &str) -> String {
    let mut name = String::new();
    for character in value.chars() {
        let character = if character.is_control() || "<>:\"/\\|?*".contains(character) {
            '_'
        } else {
            character
        };
        if name.len() + character.len_utf8() > 180 {
            break;
        }
        name.push(character);
    }
    let name = name.trim_matches([' ', '.']);
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty() {
        return "takt-file".into();
    }
    if ["CON", "PRN", "AUX", "NUL"].contains(&base.as_str())
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && matches!(base.as_bytes()[3], b'1'..=b'9'))
    {
        return format!("_{name}");
    }
    name.to_owned()
}

fn copy_download(
    mut source: impl Read,
    mut target: impl Write,
    expected: Option<u64>,
    mut progress: impl FnMut(u64) -> bool,
) -> io::Result<u64> {
    if expected.is_some_and(|size| size > DOWNLOAD_LIMIT) {
        return Err(io::Error::other("Attachment is too large"));
    }
    let mut buffer = [0u8; BUFFER_BYTES];
    let mut received = 0;
    loop {
        if !progress(received) {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "Download cancelled",
            ));
        }
        let count = source.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        received += count as u64;
        if received > DOWNLOAD_LIMIT {
            return Err(io::Error::other("Attachment is too large"));
        }
        target.write_all(&buffer[..count])?;
    }
    if expected.is_some_and(|size| size != received) {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Incomplete attachment",
        ));
    }
    target.flush()?;
    Ok(received)
}

fn publish_file(
    mut temporary: tempfile::NamedTempFile,
    directory: &Path,
    name: &str,
) -> io::Result<PathBuf> {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("takt-file");
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    for index in 0..1000 {
        let name = if index == 0 {
            name.to_owned()
        } else {
            format!("{stem} ({index}){extension}")
        };
        let destination = directory.join(name);
        match temporary.persist_noclobber(&destination) {
            Ok(_) => return Ok(destination),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                temporary = error.file
            }
            Err(error) => return Err(error.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "Too many files with this name",
    ))
}

struct DownloadSlot;
impl DownloadSlot {
    fn acquire() -> Result<Self, String> {
        ACTIVE_DOWNLOADS
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < 2).then_some(count + 1)
            })
            .map(|_| Self)
            .map_err(|_| "Two downloads are already running".to_owned())
    }
}
impl Drop for DownloadSlot {
    fn drop(&mut self) {
        ACTIVE_DOWNLOADS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[tauri::command]
pub async fn native_download_attachment(
    app: tauri::AppHandle,
    api: tauri::State<'_, Arc<NativeApi>>,
    attachment_id: Option<u64>,
    wallpaper_ticket: Option<String>,
    file_name: String,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<DownloadResult, String> {
    let slot = DownloadSlot::acquire()?;
    let api = api.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        let scope = api.download_scope().ok_or("Authentication required")?;
        let directory = destination(&app)?;
        let mut response = match (attachment_id, wallpaper_ticket.as_deref()) {
            (Some(id), None) => api.download_response(id)?,
            (None, Some(ticket)) => api.wallpaper_response(ticket)?,
            _ => return Err("Expected a single download source".to_owned()),
        };
        let expected = response.content_length();
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();
        let mut temporary = tempfile::Builder::new()
            .prefix(".takt-download-")
            .suffix(".part")
            .tempfile_in(&directory)
            .map_err(|_| "Cannot create download file")?;
        let mut last_progress = std::time::Instant::now() - std::time::Duration::from_secs(1);
        let received = copy_download(
            &mut response,
            temporary.as_file_mut(),
            expected,
            |received| {
                if api.download_scope().as_ref() != Some(&scope) {
                    return false;
                }
                if last_progress.elapsed() >= std::time::Duration::from_millis(250) {
                    last_progress = std::time::Instant::now();
                    return on_progress
                        .send(DownloadProgress {
                            received,
                            total: expected,
                        })
                        .is_ok();
                }
                true
            },
        )
        .map_err(|_| "Download failed or was cancelled; no incomplete file was saved")?;
        if api.download_scope().as_ref() != Some(&scope) {
            return Err("Download session changed".to_owned());
        }
        temporary
            .as_file()
            .sync_all()
            .map_err(|_| "Cannot finish saving the file")?;
        let file_name = if wallpaper_ticket.is_some() {
            match mime.as_str() {
                "image/jpeg" => "Aestryon.jpg".to_owned(),
                "image/png" => "Aestryon.png".to_owned(),
                "image/webp" => "Aestryon.webp".to_owned(),
                _ => return Err("Invalid wallpaper type".to_owned()),
            }
        } else {
            safe_file_name(&file_name)
        };
        let result = finish_download(temporary, &directory, file_name, mime)?;
        let _ = on_progress.send(DownloadProgress {
            received,
            total: Some(received),
        });
        Ok(result)
    })
    .await
    .map_err(|_| "Download worker stopped".to_owned())?
}

fn destination(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(not(target_os = "android"))]
    let directory = app
        .path()
        .download_dir()
        .map_err(|_| "Downloads folder is unavailable")?;
    #[cfg(target_os = "android")]
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "Download cache is unavailable")?
        .join("takt-downloads");
    fs::create_dir_all(&directory).map_err(|_| "Cannot create download folder")?;
    Ok(directory)
}
fn finish_download(
    temporary: tempfile::NamedTempFile,
    directory: &Path,
    file_name: String,
    mime: String,
) -> Result<DownloadResult, String> {
    #[cfg(not(target_os = "android"))]
    let result = {
        let path = publish_file(temporary, directory, &file_name)
            .map_err(|_| "Cannot publish the downloaded file")?;
        DownloadResult {
            file_name: path.file_name().unwrap().to_string_lossy().into_owned(),
            mime,
            handoff_id: None,
        }
    };
    #[cfg(target_os = "android")]
    let result = {
        use base64::Engine as _;
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(|_| "Cannot prepare download handoff")?;
        let id = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(random);
        temporary
            .persist_noclobber(directory.join(format!("{id}.download")))
            .map_err(|_| "Cannot finish download handoff")?;
        DownloadResult {
            file_name,
            mime,
            handoff_id: Some(id),
        }
    };
    Ok(result)
}

/// Only called after an explicit private-file or encrypted backup export.
/// Never open received documents or allow executable extensions by default.
#[cfg(feature = "private-review")]
pub(crate) fn export_private(
    app: &tauri::AppHandle,
    name: &str,
    encoded: &str,
    archive: bool,
) -> Result<serde_json::Value, String> {
    use base64::Engine as _;
    let mut file_name = if archive {
        "Takt-history.taktbackup".to_owned()
    } else {
        safe_file_name(name)
    };
    if !archive {
        let ext = file_name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(
            ext.as_str(),
            "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "mp3"
                | "ogg"
                | "mp4"
                | "webm"
                | "txt"
                | "pdf"
        ) {
            file_name.push_str(".bin");
        }
    }
    let data = zeroize::Zeroizing::new(
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(encoded)
            .map_err(|_| "invalid")?,
    );
    let directory = destination(app).map_err(|_| "storage")?;
    let mut temporary = tempfile::Builder::new()
        .prefix(".takt-download-")
        .suffix(".part")
        .tempfile_in(&directory)
        .map_err(|_| "storage")?;
    temporary
        .write_all(&data)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| "storage")?;
    let result = finish_download(
        temporary,
        &directory,
        file_name,
        "application/octet-stream".to_owned(),
    )
    .map_err(|_| "storage")?;
    serde_json::to_value(result).map_err(|_| "storage".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_stay_local_and_existing_downloads_are_never_overwritten() {
        assert_eq!(safe_file_name("../CON.txt"), "_CON.txt");
        assert_eq!(safe_file_name("NUL.txt"), "_NUL.txt");
        assert!(!safe_file_name("/a\\b:evil\n").contains('/'));
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("photo.png"), b"existing").unwrap();
        let mut file = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        file.write_all(b"original bytes").unwrap();
        let saved = publish_file(file, directory.path(), "photo.png").unwrap();
        assert_eq!(saved.file_name().unwrap(), "photo (1).png");
        assert_eq!(
            fs::read(directory.path().join("photo.png")).unwrap(),
            b"existing"
        );
        assert_eq!(fs::read(saved).unwrap(), b"original bytes");
    }
    #[test]
    fn large_download_uses_a_fixed_buffer_and_checks_completeness_and_cancellation() {
        struct Source {
            remaining: usize,
        }
        impl Read for Source {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                assert!(buffer.len() <= BUFFER_BYTES);
                let count = buffer.len().min(self.remaining);
                buffer[..count].fill(42);
                self.remaining -= count;
                Ok(count)
            }
        }
        assert_eq!(
            copy_download(
                Source {
                    remaining: 20 * 1024 * 1024
                },
                io::sink(),
                Some(20 * 1024 * 1024),
                |_| true
            )
            .unwrap(),
            20 * 1024 * 1024
        );
        assert!(copy_download(&b"short"[..], io::sink(), Some(10), |_| true).is_err());
        assert!(
            copy_download(io::repeat(0), io::sink(), Some(DOWNLOAD_LIMIT + 1), |_| {
                true
            })
            .is_err()
        );
        assert!(
            copy_download(io::repeat(0), io::sink(), None, |received| received
                < BUFFER_BYTES as u64)
            .is_err()
        );
        assert!(copy_download(io::repeat(0), io::sink(), None, |_| true).is_err());
    }
    #[test]
    fn network_and_disk_errors_remove_the_partial_file() {
        struct BrokenSource;
        impl Read for BrokenSource {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("offline"))
            }
        }
        struct FullDisk;
        impl Write for FullDisk {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::Error::other("disk full"))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let directory = tempfile::tempdir().unwrap();
        let file_path;
        {
            let mut file = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
            file_path = file.path().to_owned();
            file.write_all(b"partial").unwrap();
            assert!(copy_download(BrokenSource, file.as_file_mut(), None, |_| true).is_err());
        }
        assert!(!file_path.exists());
        assert!(copy_download(&b"data"[..], FullDisk, Some(4), |_| true).is_err());
    }
}
