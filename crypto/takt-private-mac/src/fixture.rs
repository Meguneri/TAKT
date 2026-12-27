//! Entirely local, debug-only relay for two Swift clients in TaktContract.
#[cfg(not(debug_assertions))]
compile_error!("The Swift test relay cannot be linked into release builds.");
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use std::{collections::BTreeMap, sync::Mutex};
use takt_private::{Envelope, Error, Mailbox, Relay, Result};

struct Inbox {
    read: String,
    write: String,
    cursor: u64,
    frames: Vec<(u64, Envelope)>,
}
static MAIL: Mutex<BTreeMap<String, Inbox>> = Mutex::new(BTreeMap::new());

pub struct PrivateRelay;
impl PrivateRelay {
    pub fn new() -> Result<Self> {
        Ok(Self)
    }
}
fn token() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| Error::Offline)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl Relay for PrivateRelay {
    fn register(&self) -> Result<Mailbox> {
        let id = token()?;
        let read = token()?;
        let write = token()?;
        MAIL.lock().map_err(|_| Error::Offline)?.insert(
            id.clone(),
            Inbox {
                read: read.clone(),
                write: write.clone(),
                cursor: 0,
                frames: vec![],
            },
        );
        Ok(Mailbox { id, read, write })
    }
    fn upload(&self, mailbox: &str, token: &str, frame: &Envelope) -> Result<()> {
        let mut mail = MAIL.lock().map_err(|_| Error::Offline)?;
        let inbox = mail
            .get_mut(mailbox)
            .filter(|b| b.write == token)
            .ok_or(Error::Denied)?;
        if let Some((_, old)) = inbox.frames.iter().find(|(_, v)| v.id == frame.id) {
            if old != frame {
                return Err(Error::Conflict);
            }
        } else {
            inbox.cursor += 1;
            inbox.frames.push((inbox.cursor, frame.clone()));
        }
        Ok(())
    }
    fn page(&self, mailbox: &str, token: &str, after: u64) -> Result<Vec<(u64, Envelope)>> {
        let mail = MAIL.lock().map_err(|_| Error::Offline)?;
        let inbox = mail
            .get(mailbox)
            .filter(|b| b.read == token)
            .ok_or(Error::Denied)?;
        Ok(inbox
            .frames
            .iter()
            .filter(|(seq, _)| *seq > after)
            .take(8)
            .cloned()
            .collect())
    }
    fn erase(&self, mailbox: &str, token: &str, id: &str) -> Result<()> {
        let mut mail = MAIL.lock().map_err(|_| Error::Offline)?;
        let inbox = mail
            .get_mut(mailbox)
            .filter(|b| b.read == token)
            .ok_or(Error::Denied)?;
        inbox.frames.retain(|(_, v)| v.id != id);
        Ok(())
    }
}
