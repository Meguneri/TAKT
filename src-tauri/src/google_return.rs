// The browser carries only the short-lived proof. The Takt ticket never leaves
// the initiating client. One ephemeral loopback address per sign-in attempt.
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

static ATTEMPT: AtomicU64 = AtomicU64::new(0);

const PAGE: &str = r#"<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Такт</title><style>body{margin:12vh auto;width:85%;max-width:420px;color:#eff3ff;background:#10162a;font:17px system-ui}h2{color:#82e4de}</style>
<h2>Такт</h2><p>Подтверждаем выбор…</p><script>
const value=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
if (/^(?:[a-zA-Z0-9_-]{32}|cancel)$/.test(value)) {
  fetch(location.pathname+'/'+value,{method:'POST',credentials:'omit',referrerPolicy:'no-referrer'}).then(r=>{
    if (!r.ok) throw Error();
    document.querySelector('p').textContent=value==='cancel'?'Вход отменён.':'Вернитесь в Такт. Вкладку можно закрыть.';
    window.close();
  }).catch(()=>document.querySelector('p').textContent='Повторите вход в Такте.');
}
</script></html>"#;

fn receive(mut socket: TcpStream, path: &str, host: &str) -> Option<String> {
    use std::io::Read;
    socket.set_nonblocking(false).ok()?;
    socket.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    socket.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut lines = BufReader::new((&socket).take(16384)).lines();
    let request = lines.next()?.ok()?;
    let mut valid_host = false;
    let mut local_origin = false;
    for line in lines {
        let line = line.ok()?;
        if line.is_empty() { break; }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("host") { valid_host = value.trim() == host; }
            if key.eq_ignore_ascii_case("origin") { local_origin = value.trim() == format!("http://{host}"); }
        }
    }
    if !valid_host { return None; }
    let result = if request == format!("GET {path} HTTP/1.1") {
        None
    } else {
        let proof = request.strip_prefix(&format!("POST {path}/"))?.strip_suffix(" HTTP/1.1")?;
        if !local_origin || !(proof == "cancel" || (proof.len() == 32 &&
            proof.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))) { return None; }
        Some(proof.to_owned())
    };
    let body = if result.is_some() { "" } else { PAGE };
    let _ = write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len());
    result
}

#[tauri::command]
pub fn begin_google_return(window: tauri::Window, on_return: tauri::ipc::Channel<String>) -> Result<String, String> {
    if window.label() != "main" { return Err("Invalid window".into()); }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let host = listener.local_addr().map_err(|e| e.to_string())?.to_string();
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let path = format!("/takt/{nonce}");
    let address = format!("http://{host}{path}");
    let id = ATTEMPT.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline && ATTEMPT.load(Ordering::SeqCst) == id {
            match listener.accept() {
                Ok((socket, _)) => {
                    if let Some(proof) = receive(socket, &path, &host) {
                        if ATTEMPT.load(Ordering::SeqCst) == id {
                            let _ = on_return.send(proof);
                            #[cfg(desktop)]
                            { let _ = window.unminimize(); let _ = window.set_focus(); }
                        }
                        return;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = on_return.send("cancel".to_owned());
    });
    Ok(address)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accept_proof_from_the_local_page_for_this_attempt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let send = |path: &str, origin: &str| {
            let mut client = TcpStream::connect(&host).unwrap();
            write!(client, "POST {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\n\r\n").unwrap();
            receive(listener.accept().unwrap().0, "/takt/random", &host)
        };
        let origin = format!("http://{host}");
        let path = format!("/takt/random/{}", "x".repeat(32));
        assert_eq!(send(&path, "https://example.org"), None);
        assert_eq!(send("/takt/other/cancel", &origin), None);
        assert_eq!(send("/takt/random/short", &origin), None);
        assert_eq!(send(&path, &origin), Some("x".repeat(32)));
    }
}
