//! Native WebViews do not preserve mutation bodies consistently. Send them
//! through bounded IPC chunks and stream them to the authenticated transport.
use crate::native_api::{NativeApi, cancellable_sync_read};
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
struct SyncRead {
    task: tauri::async_runtime::JoinHandle<()>,
    identity: Arc<()>,
}
#[derive(Clone, Default)]
pub struct NativeRequests(
    Arc<Mutex<HashMap<String, (Arc<Mutex<Upload>>, Arc<AtomicBool>)>>>,
    Arc<Mutex<HashMap<String, SyncRead>>>,
);

impl NativeRequests {
    fn start_sync_read<F, D>(&self, id: String, operation: F, deliver: D) -> Result<(), String>
    where F: std::future::Future<Output = tauri::http::Response<Vec<u8>>> + Send + 'static,
          D: FnOnce(tauri::http::Response<Vec<u8>>) + Send + 'static {
        // Reads have independent bounded capacity: a stalled upload must not
        // prevent messages or the foreground state from synchronizing.
        let uploads = self.0.lock().map_err(|_| "Request lock unavailable")?;
        let mut active = self.1.lock().map_err(|_| "Request lock unavailable")?;
        if active.len() >= 8 || active.contains_key(&id) || uploads.contains_key(&id) {
            return Err("Too many native synchronization requests".into());
        }
        let requests = self.clone();
        let task_id = id.clone();
        let identity = Arc::new(());
        let task_identity = identity.clone();
        let task = tauri::async_runtime::spawn(async move {
            let response = operation.await;
            if requests.finish_sync_read(&task_id, &task_identity) { deliver(response); }
        });
        active.insert(id, SyncRead {task, identity});
        Ok(())
    }

    fn finish_sync_read(&self, id: &str, identity: &Arc<()>) -> bool {
        self.1.lock().map(|mut active| {
            if !active.get(id).is_some_and(|entry| Arc::ptr_eq(&entry.identity, identity)) { return false; }
            active.remove(id).is_some()
        }).unwrap_or(false)
    }

    fn cancel(&self, id: &str) {
        if let Ok(mut active) = self.1.lock() {
            // Abort drops the actual async HTTP future, including a stalled
            // response body. A replacement can start immediately after wake.
            if let Some(request) = active.remove(id) { request.task.abort(); }
        }
        if let Ok(active) = self.0.lock() {
            // Keep mutation accounting until the upload worker really exits;
            // an ambiguous POST must never be automatically sent a second time.
            if let Some((_, cancelled)) = active.get(id) { cancelled.store(true, Ordering::Release); }
        }
    }
}

fn deliver_response(events: &tauri::ipc::Channel<Value>, response: tauri::http::Response<Vec<u8>>) {
    let headers: HashMap<_, _> = response.headers().iter().filter_map(|(key, value)| value.to_str().ok().map(|value| (key.to_string(), value.to_owned()))).collect();
    let _ = events.send(json!({"type":"response", "status":response.status().as_u16(), "headers":headers, "body":STANDARD.encode(response.body())}));
}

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

fn ipc_request(path: &str, method: &str, headers: HashMap<String, String>, token: &str) -> Result<tauri::http::Request<Vec<u8>>, String> {
    let url = request_url(path, method)?;
    let mut builder = tauri::http::Request::builder().uri(url).method(method)
        .header("origin", "https://tauri.localhost").header("x-takt-native-token", token);
    for (key, value) in headers {
        if ["accept", "accept-language", "content-type", "x-csrf-token", "x-takt-device-id", "x-takt-device-label", "x-takt-device-key", "x-takt-features"].contains(&key.to_ascii_lowercase().as_str()) {
            builder = builder.header(key, value);
        }
    }
    builder.body(Vec::new()).map_err(|_| "Invalid request headers".into())
}

#[tauri::command]
pub fn native_request_start(
    api: tauri::State<'_, Arc<NativeApi>>, requests: tauri::State<'_, NativeRequests>,
    id: String, path: String, method: String, headers: HashMap<String, String>, total: u64,
    events: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    if total > LIMIT || (method == "GET" && total != 0) || id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') { return Err("Invalid request size or ID".into()); }
    let request = ipc_request(&path, &method, headers, &api.token())?;
    if cancellable_sync_read(&method, &path) {
        let api = api.inner().clone();
        return requests.start_sync_read(id, async move { api.handle_sync_read(request).await },
            move |response| deliver_response(&events, response));
    }
    let (sender, receiver) = sync_channel(2);
    let cancelled = Arc::new(AtomicBool::new(false));
    let mut active = requests.0.lock().map_err(|_| "Request lock unavailable")?;
    if active.len() >= 8 || active.contains_key(&id)
        || requests.1.lock().map_err(|_| "Request lock unavailable")?.contains_key(&id) { return Err("Too many native requests".into()); }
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
            deliver_response(&events, response);
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn native_request_chunk(requests: tauri::State<'_, NativeRequests>, id: String, body: String) -> Result<(), String> {
    if body.len() > CHUNK.div_ceil(3) * 4 { return Err("Request chunk too large".into()); }
    let bytes = STANDARD.decode(body).map_err(|_| "Invalid chunk encoding")?;
    enqueue_chunk(requests.inner().clone(), id, bytes).await
}

#[tauri::command]
pub fn native_request_capabilities(request: tauri::ipc::Request<'_>) -> bool {
    matches!(request.body(), tauri::ipc::InvokeBody::Raw(bytes) if bytes == b"TAKT")
        && request.headers().get("x-takt-request-id").is_some_and(|id| id == "probe")
}

#[tauri::command]
pub async fn native_request_binary_chunk(requests: tauri::State<'_, NativeRequests>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request.headers().get("x-takt-request-id").and_then(|value| value.to_str().ok())
        .ok_or("Missing request ID")?.to_owned();
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() <= CHUNK => bytes.clone(),
        _ => return Err("Invalid binary chunk".into()),
    };
    enqueue_chunk(requests.inner().clone(), id, bytes).await
}

async fn enqueue_chunk(requests: NativeRequests, id: String, bytes: Vec<u8>) -> Result<(), String> {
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
    requests.cancel(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_and_legacy_queue_preserves_bytes_limits_and_cancellation() {
        let requests = NativeRequests::default();
        let (sender, receiver) = sync_channel(2);
        let cancelled = Arc::new(AtomicBool::new(false));
        let bytes: Vec<u8> = (0..CHUNK).map(|i| (i % 256) as u8).collect();
        requests.0.lock().unwrap().insert("fixture".into(), (Arc::new(Mutex::new(Upload {
            sender, cancelled: cancelled.clone(), sent: 0, total: CHUNK as u64,
        })), cancelled.clone()));
        tauri::async_runtime::block_on(async {
            assert!(enqueue_chunk(requests.clone(), "fixture".into(), vec![]).await.is_err());
            assert!(enqueue_chunk(requests.clone(), "fixture".into(), vec![0; CHUNK + 1]).await.is_err());
            enqueue_chunk(requests.clone(), "fixture".into(), bytes.clone()).await.unwrap();
            assert_eq!(receiver.recv().unwrap(), bytes);
            assert!(enqueue_chunk(requests.clone(), "fixture".into(), vec![1]).await.is_err());
            requests.cancel("fixture");
            assert!(enqueue_chunk(requests.clone(), "fixture".into(), vec![1]).await.is_err());
        });
        assert!(cancelled.load(Ordering::Acquire));
    }

    #[test]
    fn ipc_preserves_feed_capability_and_session_headers_without_trusting_transport_headers() {
        for (path, method) in [("/api/state", "GET"), ("/api/events?after=42", "GET"), ("/api/notifications/settings", "POST")] {
            let headers = HashMap::from([
                ("X-Takt-Features".into(), "feeds-v1".into()),
                ("X-Takt-Device-Id".into(), "device-fixture".into()),
                ("X-CSRF-Token".into(), "csrf-fixture".into()),
                ("Content-Type".into(), "application/json".into()),
                ("Cookie".into(), "untrusted-cookie".into()),
                ("Origin".into(), "https://outside.test".into()),
                ("X-Takt-Native-Token".into(), "untrusted-token".into()),
            ]);
            let request = ipc_request(path, method, headers, "launch-fixture").unwrap();
            assert_eq!(request.headers().get("x-takt-features").and_then(|value| value.to_str().ok()), Some("feeds-v1"), "IPC must keep feeds visible on state/realtime and settings requests");
            assert_eq!(request.headers()["x-takt-device-id"], "device-fixture");
            assert_eq!(request.headers()["x-csrf-token"], "csrf-fixture");
            assert_eq!(request.headers()["content-type"], "application/json");
            assert_eq!(request.headers()["origin"], "https://tauri.localhost");
            assert_eq!(request.headers()["x-takt-native-token"], "launch-fixture");
            assert!(!request.headers().contains_key("cookie"));
            assert_eq!(request.method(), method);
        }
        let legacy = ipc_request("/api/state", "GET", HashMap::new(), "launch-fixture").unwrap();
        assert!(!legacy.headers().contains_key("x-takt-features"), "legacy clients must not gain feed support implicitly");
    }

    #[test]
    fn cancelled_sync_reads_release_connections_and_capacity_before_timeouts() {
        use std::{io::Write, net::TcpListener, time::Instant};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let (accepted, arrivals) = std::sync::mpsc::channel();
        let (closed, closures) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            let mut workers = Vec::new();
            for _ in 0..9 {
                let (mut connection, _) = listener.accept().unwrap();
                let accepted = accepted.clone();
                let closed = closed.clone();
                workers.push(std::thread::spawn(move || {
                    connection.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    let mut headers = Vec::new();
                    let mut byte = [0];
                    while !headers.ends_with(b"\r\n\r\n") {
                        if connection.read(&mut byte).unwrap_or(0) == 0 { return; }
                        headers.push(byte[0]);
                    }
                    let headers = String::from_utf8(headers).unwrap();
                    if headers.contains("hold=") {
                        if headers.contains("hold=body") {
                            connection.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nContent-Type: application/json\r\n\r\n{").unwrap();
                        }
                        accepted.send(()).unwrap();
                        // A cancelled request must close its socket even when
                        // the server has not sent headers or finished a body.
                        let disconnected = match connection.read(&mut byte) {
                            Ok(0) => true,
                            Err(error) => !matches!(
                                error.kind(),
                                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                            ),
                            Ok(_) => false,
                        };
                        let _ = closed.send(disconnected);
                    } else {
                        connection.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
                    }
                }));
            }
            for worker in workers { worker.join().unwrap(); }
        });
        let api = NativeApi::new().unwrap();
        let requests = NativeRequests::default();
        let (delivered, responses) = std::sync::mpsc::channel();
        // Existing uploads retain their capacity and cancellation semantics.
        for index in 0..8 {
            let (sender, _receiver) = sync_channel(2);
            let cancelled = Arc::new(AtomicBool::new(false));
            requests.0.lock().unwrap().insert(format!("upload-{index}"),
                (Arc::new(Mutex::new(Upload {sender, cancelled:cancelled.clone(), sent:0, total:100})), cancelled));
        }
        for index in 0..8 {
            let api = api.clone();
            let origin = origin.clone();
            let delivered = delivered.clone();
            let request = tauri::http::Request::builder()
                .uri(format!("https://takt-api.localhost/api/chats/42/messages?hold={}", if index % 2 == 0 { "headers" } else { "body" }))
                .header("origin", "https://tauri.localhost").header("x-takt-native-token", api.token()).body(Vec::new()).unwrap();
            requests.start_sync_read(format!("read-{index}"), async move { api.handle_test_sync_read(request, &origin).await },
                move |response| { let _ = delivered.send(response); }).unwrap();
        }
        for _ in 0..8 { arrivals.recv_timeout(Duration::from_secs(3)).unwrap(); }
        assert!(requests.start_sync_read("overflow".into(), std::future::pending(), |_| {}).is_err(), "the independent read pool remains bounded");
        let resumed = Instant::now();
        for index in 0..8 { requests.cancel(&format!("read-{index}")); }
        let fresh_api = api.clone();
        let request = tauri::http::Request::builder().uri("https://takt-api.localhost/api/state")
            .header("origin", "https://tauri.localhost").header("x-takt-native-token", api.token()).body(Vec::new()).unwrap();
        requests.start_sync_read("foreground".into(), async move { fresh_api.handle_test_sync_read(request, &origin).await },
            move |response| { delivered.send(response).unwrap(); }).unwrap();
        let response = responses.recv_timeout(Duration::from_secs(1)).expect("foreground synchronization cannot wait for abandoned request deadlines");
        assert!(resumed.elapsed() < Duration::from_secs(1));
        assert_eq!(response.body(), br#"{"ok":true}"#);
        assert_eq!(response.headers()["access-control-allow-origin"], "https://tauri.localhost");
        assert_eq!(response.headers()["cache-control"], "no-store");
        for _ in 0..8 { assert!(closures.recv_timeout(Duration::from_secs(1)).unwrap(), "abort must release the actual network request"); }
        assert_eq!(requests.0.lock().unwrap().len(), 8);
        requests.cancel("upload-0");
        assert!(requests.0.lock().unwrap()["upload-0"].1.load(Ordering::Acquire));
        assert_eq!(requests.0.lock().unwrap().len(), 8, "cancelling an ambiguous mutation never frees its worker prematurely");
        assert!(responses.try_recv().is_err(), "abandoned reads never deliver late responses");
        server.join().unwrap();
    }

    #[test]
    fn immediate_sync_completion_or_cancellation_never_leaves_a_registered_task() {
        let requests = NativeRequests::default();
        let (delivered, responses) = std::sync::mpsc::channel();
        for index in 0..100 {
            let id = format!("read-{index}");
            requests.start_sync_read(id.clone(), std::future::pending(), |_| {}).unwrap();
            requests.cancel(&id);
            assert!(requests.1.lock().unwrap().is_empty());
            let delivered = delivered.clone();
            requests.start_sync_read(id, async { tauri::http::Response::new(Vec::new()) },
                move |response| { let _ = delivered.send(response); }).unwrap();
            responses.recv_timeout(Duration::from_secs(1)).unwrap();
            assert!(requests.1.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn an_old_completion_cannot_remove_a_replacement_with_the_same_request_id() {
        let requests = NativeRequests::default();
        requests.start_sync_read("reused".into(), std::future::pending(), |_| {}).unwrap();
        let old_identity = requests.1.lock().unwrap()["reused"].identity.clone();
        requests.cancel("reused");
        requests.start_sync_read("reused".into(), std::future::pending(), |_| {}).unwrap();
        assert!(!requests.finish_sync_read("reused", &old_identity));
        assert_eq!(requests.1.lock().unwrap().len(), 1);
        requests.cancel("reused");
        assert!(requests.1.lock().unwrap().is_empty());
    }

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
