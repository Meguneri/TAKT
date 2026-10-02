//! Local, bounded diagnostics. Never persist panic payloads, URLs or message text.
use std::{fs, io::Write, path::PathBuf, sync::{Mutex, OnceLock}, time::{SystemTime, UNIX_EPOCH}};

static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();
static WRITER: Mutex<()> = Mutex::new(());
const MAX_LOG_BYTES: u64 = 64 * 1024;

pub fn install(directory: PathBuf) {
    if DIRECTORY.set(directory).is_err() { return; }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // A panic payload can include credentials or plaintext: deliberately omit it.
        record("rust-panic", info.location().map(|location| location.line()));
        previous(info);
    }));
    record("process-start", None);
}

fn record(kind: &str, line: Option<u32>) {
    let Some(directory) = DIRECTORY.get() else { return; };
    let _ = write_event(directory, kind, line);
}

fn write_event(directory: &std::path::Path, kind: &str, line: Option<u32>) -> std::io::Result<()> {
    // A panic must not wait on another thread that may already be unwinding.
    let _guard = WRITER.try_lock().map_err(|_| std::io::Error::new(
        std::io::ErrorKind::WouldBlock, "diagnostics writer unavailable"))?;
    fs::create_dir_all(directory)?;
    let path = directory.join("native-events.log");
    let seconds = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let row = format!("time={seconds} event={kind} pid={} line={}\n", std::process::id(), line.unwrap_or(0));
    if row.len() as u64 > MAX_LOG_BYTES { return Err(std::io::Error::new(
        std::io::ErrorKind::InvalidInput, "diagnostics event too large")); }
    let mut options = fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path)?;
    if file.metadata()?.len().saturating_add(row.len() as u64) > MAX_LOG_BYTES {
        // Copy + truncate works when a previous archive already exists on
        // Windows. If archiving fails, return before appending anything.
        fs::copy(&path, directory.join("native-events.previous.log"))?;
        // Windows append-only handles have FILE_APPEND_DATA, not the
        // FILE_WRITE_DATA permission required by set_len. Reopen for truncate
        // only after the archive succeeded, under the same writer guard.
        drop(file);
        file = fs::OpenOptions::new().write(true).truncate(true).open(&path)?;
    }
    file.write_all(row.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_log_rotates_and_contains_only_metadata() {
        let directory = std::env::temp_dir().join(format!("takt-diagnostics-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("native-events.log"), vec![b'x'; 64 * 1024]).unwrap();
        write_event(&directory, "rust-panic", Some(42)).unwrap();
        let value = fs::read_to_string(directory.join("native-events.log")).unwrap();
        assert!(value.contains("event=rust-panic"));
        assert!(value.contains("line=42"));
        assert!(value.len() < 150);
        assert_eq!(fs::metadata(directory.join("native-events.previous.log")).unwrap().len(), 64 * 1024);
        // A second rotation must replace the previous archive, not disable logging.
        fs::write(directory.join("native-events.log"), vec![b'y'; MAX_LOG_BYTES as usize - 1]).unwrap();
        write_event(&directory, "process-start", None).unwrap();
        assert!(fs::metadata(directory.join("native-events.log")).unwrap().len() < 150);
        assert_eq!(fs::metadata(directory.join("native-events.previous.log")).unwrap().len(), MAX_LOG_BYTES - 1);
        fs::remove_file(directory.join("native-events.log")).unwrap();
        fs::remove_file(directory.join("native-events.previous.log")).unwrap();
        fs::remove_dir(directory).unwrap();
    }
    #[test]
    fn archive_failure_never_appends_past_limit() {
        let directory = std::env::temp_dir().join(format!("takt-diagnostics-failure-{}", std::process::id()));
        fs::create_dir_all(directory.join("native-events.previous.log")).unwrap();
        fs::write(directory.join("native-events.log"), vec![b'x'; MAX_LOG_BYTES as usize - 1]).unwrap();
        assert!(write_event(&directory, "rust-panic", Some(42)).is_err());
        assert_eq!(fs::metadata(directory.join("native-events.log")).unwrap().len(), MAX_LOG_BYTES - 1);
        fs::remove_file(directory.join("native-events.log")).unwrap();
        fs::remove_dir(directory.join("native-events.previous.log")).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
