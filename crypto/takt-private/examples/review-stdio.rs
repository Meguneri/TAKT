//! Fixture only. This binary has no network client and is never bundled.
//! The local regression runner supplies a private in-memory relay over pipes.
use serde_json::{json, Value};
use std::{
    io::{self, Write},
    path::PathBuf,
};
use takt_private::{bridge::Bridge, Envelope, Error, Mailbox, Relay, Result};
struct Fixture;
fn send(out: Value) -> Result<()> {
    let mut writer = io::stdout().lock();
    writeln!(writer, "{out}")
        .and_then(|_| writer.flush())
        .map_err(|_| Error::Offline)
}
fn read() -> Result<Value> {
    let mut line = String::new();
    if io::stdin()
        .read_line(&mut line)
        .map_err(|_| Error::Offline)?
        == 0
    {
        return Err(Error::Offline);
    }
    serde_json::from_str(&line).map_err(|_| Error::Invalid)
}
fn rpc(payload: Value) -> Result<Value> {
    send(payload)?;
    let value = read()?;
    if value.is_null() {
        return Err(Error::Offline);
    }
    Ok(value)
}
impl Relay for Fixture {
    fn register(&self) -> Result<Mailbox> {
        serde_json::from_value(rpc(json!({"relay":"register"}))?).map_err(|_| Error::Offline)
    }
    fn upload(&self, mailbox: &str, write: &str, frame: &Envelope) -> Result<()> {
        rpc(json!({"relay":"upload","mailbox":mailbox,"token":write,"frame":frame})).map(|_| ())
    }
    fn page(&self, mailbox: &str, read: &str, after: u64) -> Result<Vec<(u64, Envelope)>> {
        serde_json::from_value(rpc(
            json!({"relay":"page","mailbox":mailbox,"token":read,"after":after}),
        )?)
        .map_err(|_| Error::Offline)
    }
    fn erase(&self, mailbox: &str, read: &str, envelope: &str) -> Result<()> {
        rpc(json!({"relay":"erase","mailbox":mailbox,"token":read,"envelope":envelope})).map(|_| ())
    }
}
fn main() {
    let root = PathBuf::from(
        std::env::var_os("TAKT_PRIVATE_FIXTURE").expect("Missing isolated fixture root"),
    );
    assert!(root.is_absolute() && root.ends_with("private-test"));
    let mut active = Bridge::default();
    while let Ok(value) = read() {
        let response = match serde_json::from_value(value)
            .map_err(|_| Error::Invalid)
            .and_then(|r| active.run(&root, &Fixture, r))
        {
            Ok(value) => json!({"result":value}),
            Err(error) => json!({"error":error}),
        };
        if send(response).is_err() {
            break;
        }
    }
}
