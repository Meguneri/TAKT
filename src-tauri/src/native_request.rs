//! Android WebResourceRequest has no body. Send mutation bodies through bounded
//! IPC chunks and stream them to the existing authenticated native transport.
use crate::native_api::NativeApi;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{collections::HashMap, io::{self, Read}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}, mpsc::{sync_channel, Receiver, SyncSender}}, time::Duration};

const CHUNK: usize = 64 * 1024;
const LIMIT: u64 = 105 * 1024 * 1024;

struct Upload {
    sender: SyncSender<Vec<u8>>,
    cancelled: Arc<AtomicBool>,
    sent: u64,
    total: u64,
}
#[derive(Clone, Default)]
pub struct NativeRequests(Arc<Mutex<HashMap<String, (Arc<Mutex<Upload>>, Arc<AtomicBool>)>>>);

struct UploadReader {
    receiver: Receiver<Vec<u8>>,
    cancelled: Arc<AtomicBool>,
    chunk: io::Cursor<Vec<u8>>,
    received: u64,
    reported: u64,
    total: u64,
    progress: Box<dyn Fn(u64) + Send>,
}
impl Read for UploadReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.cancelled.load(Ordering::Acquire) { return Err(io::Error::other("Upload cancelled")); }
        if out.is_empty() || self.received == self.total { return Ok(0); }
        if self.chunk.position() as usize == self.chunk.get_ref().len() {
            let deadline = std::time::Instant::now() + Duration::from_secs(45);
            let bytes = loop {
                if self.cancelled.load(Ordering::Acquire) || std::time::Instant::now() >= deadline { return Err(io::Error::other("Upload interrupted")); }
                match self.receiver.recv_timeout(Duration::from_millis(250)) {
                    Ok(bytes) => break bytes,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(_) => return Err(io::Error::other("Upload interrupted")),
                }
            };
            if bytes.is_empty() || bytes.len() > CHUNK || self.received + bytes.len() as u64 > self.total {
                return Err(io::Error::other("Invalid upload length"));
            }
            self.chunk = io::Cursor::new(bytes);
        }
        let read = self.chunk.read(out)?;
        self.received += read as u64;
        if self.received == self.total || self.received - self.reported >= CHUNK as u64 {
            self.reported = self.received;
            (self.progress)(self.received);
        }
        Ok(read)
    }
}

fn request_url(path: &str, method: &str) -> Result<String, String> {
    if !["GET", "POST", "PUT", "PATCH", "DELETE"].contains(&method) || !path.starts_with("/api/") || path.contains('#') || path.contains('\\') {
        return Err("Invalid native request".into());
    }
    let url = reqwest::Url::parse(&format!("https://takt-api.localhost{path}")).map_err(|_| "Invalid path")?;
    if url.host_str() != Some("takt-api.localhost") || !url.path().starts_with("/api/") { return Err("Invalid path".into()); }
    Ok(url.to_string())
}

#[tauri::command]
pub fn native_request_start(
    api: tauri::State<'_, Arc<NativeApi>>, requests: tauri::State<'_, NativeRequests>,
    id: String, path: String, method: String, headers: HashMap<String, String>, total: u64,
    events: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    if total > LIMIT || (method == "GET" && total != 0) || id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') { return Err("Invalid request size or ID".into()); }
    let url = request_url(&path, &method)?;
    let mut builder = tauri::http::Request::builder().uri(url).method(method.as_str())
        .header("origin", "https://tauri.localhost").header("x-takt-native-token", api.token());
    for (key, value) in headers {
        if ["accept", "accept-language", "content-type", "x-csrf-token", "x-takt-device-id", "x-takt-device-label", "x-takt-device-key"].contains(&key.to_ascii_lowercase().as_str()) {
            builder = builder.header(key, value);
        }
    }
    let request = builder.body(Vec::new()).map_err(|_| "Invalid request headers")?;
    let (sender, receiver) = sync_channel(2);
    let cancelled = Arc::new(AtomicBool::new(false));
    let mut active = requests.0.lock().map_err(|_| "Request lock unavailable")?;
    if active.len() >= 8 || active.contains_key(&id) { return Err("Too many native requests".into()); }
    active.insert(id.clone(), (Arc::new(Mutex::new(Upload { sender, cancelled: cancelled.clone(), sent: 0, total })), cancelled.clone()));
    drop(active);
    let progress = events.clone();
    let reader = UploadReader { receiver, cancelled: cancelled.clone(), chunk: io::Cursor::new(Vec::new()), received: 0, reported: 0, total,
        progress: Box::new(move |loaded| { let _ = progress.send(json!({"type":"progress", "loaded":loaded, "total":total})); }) };
    let api = api.inner().clone();
    let requests = requests.inner().clone();
    std::thread::spawn(move || {
        let body = if method == "GET" { None } else { Some(reqwest::blocking::Body::sized(reader, total)) };
        let response = api.handle_stream(request, body);
        if let Ok(mut active) = requests.0.lock() { active.remove(&id); }
        if !cancelled.load(Ordering::Acquire) {
            let headers: HashMap<_, _> = response.headers().iter().filter_map(|(key, value)| value.to_str().ok().map(|value| (key.to_string(), value.to_owned()))).collect();
            let _ = events.send(json!({"type":"response", "status":response.status().as_u16(), "headers":headers, "body":STANDARD.encode(response.body())}));
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn native_request_chunk(requests: tauri::State<'_, NativeRequests>, id: String, body: String) -> Result<(), String> {
    if body.len() > CHUNK.div_ceil(3) * 4 { return Err("Request chunk too large".into()); }
    let bytes = STANDARD.decode(body).map_err(|_| "Invalid chunk encoding")?;
    if bytes.is_empty() || bytes.len() > CHUNK { return Err("Invalid chunk size".into()); }
    let (upload, _) = requests.0.lock().map_err(|_| "Request lock unavailable")?.get(&id).cloned().ok_or("Request finished")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut upload = upload.lock().map_err(|_| "Upload lock unavailable")?;
        if upload.cancelled.load(Ordering::Acquire) || upload.sent + bytes.len() as u64 > upload.total { return Err("Upload cancelled or too large".into()); }
        let size = bytes.len() as u64;
        upload.sender.send(bytes).map_err(|_| "Upload interrupted")?;
        upload.sent += size;
        Ok(())
    }).await.map_err(|_| "Upload worker failed")?
}

#[tauri::command]
pub fn native_request_cancel(requests: tauri::State<'_, NativeRequests>, id: String) {
    if let Ok(active) = requests.0.lock() {
        // Cancellation must never wait for a chunk blocked on backpressure.
        if let Some((_, cancelled)) = active.get(&id) {
            cancelled.store(true, Ordering::Release);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mutation_paths_cannot_escape_the_api() {
        for (path, method) in [("//evil.test/api/login", "POST"), ("/api/../../secret", "POST"), ("/api/auth/login", "CONNECT"), ("/api/\\evil", "POST")] {
            assert!(request_url(path, method).is_err());
        }
        assert!(request_url("/api/auth/login", "POST").is_ok());
        assert!(request_url("/api/session", "GET").is_ok());
    }
    #[test]
    fn streams_exact_binary_chunks_and_honors_cancellation() {
        let (sender, receiver) = sync_channel(2);
        sender.send(vec![0, 255, 10]).unwrap(); sender.send(vec![42]).unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut reader = UploadReader {receiver, cancelled:cancelled.clone(), chunk:io::Cursor::new(Vec::new()), received:0,reported:0,total:4,progress:Box::new(|_| {})};
        let mut bytes = Vec::new(); reader.read_to_end(&mut bytes).unwrap(); assert_eq!(bytes, [0,255,10,42]);
        cancelled.store(true, Ordering::Release); assert!(reader.read(&mut [0]).is_err());
    }
    #[test]
    fn rejects_truncated_and_oversized_bodies() {
        for bytes in [vec![1], vec![1,2,3]] {
            let (sender, receiver) = sync_channel(2); sender.send(bytes).unwrap(); drop(sender);
            let mut reader = UploadReader {receiver,cancelled:Arc::new(AtomicBool::new(false)),chunk:io::Cursor::new(Vec::new()),received:0,reported:0,total:2,progress:Box::new(|_| {})};
            assert!(reader.read_to_end(&mut Vec::new()).is_err());
        }
    }
}
