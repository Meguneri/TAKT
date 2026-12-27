//! Private review rooms. Only this crate and the encrypted local vault can see
//! the OpenMLS snapshot. The UI gets purpose-specific projections and the relay
//! gets independent, padded envelopes. There is no ordinary chat transport here.
#![forbid(unsafe_code)]
mod archive;
pub mod bridge;
mod membership;
mod messages;
mod vault;
mod wire;
pub use archive::ImportRow;
pub use membership::Transfer;
pub use messages::{Action, Upload};
pub use wire::{Envelope, Mailbox, Relay, SyncReport};

use archive::Archive;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use membership::{Bootstrap, Contact, Invitation};
use messages::{Event, Message};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use takt_mls::{Authenticated, PersistentMlsClient};
use wire::{Inbox, Pending, Route};
use zeroize::{Zeroize, Zeroizing};

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Invalid,
    Unverified,
    Protocol,
    Storage,
    Locked,
    Busy,
    Missing,
    Exists,
    Limit,
    Reopen,
    Passphrase,
    NotReady,
    Offline,
    Expired,
    Conflict,
    Denied,
    Waiting,
}
pub type Result<T> = std::result::Result<T, Error>;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_secs())
        .unwrap_or_default()
}
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut buf = [0; N];
    getrandom::fill(&mut buf).map_err(|_| Error::Storage)?;
    Ok(buf)
}
fn bytes(raw: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(raw)
}
fn decode(value: &str, max: usize) -> Result<Vec<u8>> {
    if value.len() > (max * 4).div_ceil(3) {
        return Err(Error::Limit);
    }
    let raw = URL_SAFE_NO_PAD.decode(value).map_err(|_| Error::Invalid)?;
    if raw.len() > max || bytes(&raw) != value {
        return Err(Error::Invalid);
    }
    Ok(raw)
}
fn canonical(value: &str, length: usize) -> Result<Vec<u8>> {
    let raw = decode(value, length)?;
    if raw.len() != length {
        return Err(Error::Invalid);
    }
    Ok(raw)
}
fn digest(data: &[u8]) -> String {
    bytes(&Sha256::digest(data))
}
fn label(value: &str) -> Result<()> {
    if value.trim().is_empty()
        || value.chars().count() > 60
        || value.chars().any(|c| {
            c.is_control()
                || ('\u{202a}'..='\u{202e}').contains(&c)
                || ('\u{2066}'..='\u{2069}').contains(&c)
        })
    {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn text(value: &str) -> Result<()> {
    if value.chars().count() > 12000 || value.contains('\0') {
        return Err(Error::Limit);
    }
    Ok(())
}
fn identity(mls: &PersistentMlsClient) -> String {
    bytes(mls.identity_key())
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "type",
    content = "data",
    deny_unknown_fields,
    rename_all = "snake_case"
)]
enum Packet {
    Start(Bootstrap),
    Bind(Route),
    Roster(BTreeMap<String, Contact>),
    Event(Event),
    LinkedDraft {
        room: String,
        text: String,
        revision: u64,
    },
}
#[derive(Clone, Serialize, Deserialize)]
struct SharedDraft {
    room: String,
    author: String,
    text: String,
    revision: u64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Notice {
    time: u64,
    epoch: u64,
    code: String,
    device: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Room {
    id: String,
    title: String,
    owner: String,
    personal: bool,
    inbox: Inbox,
    contacts: BTreeMap<String, Contact>,
    epoch: u64,
    comparison: String,
    verified: bool,
    waiting: bool,
    removed: bool,
    invitation: Option<Invitation>,
    notices: Vec<Notice>,
    outbox: VecDeque<Pending>,
    #[serde(default)]
    controls: VecDeque<membership::ControlDelivery>,
    processed: VecDeque<String>,
    retry_cursor: u64,
    messages: Vec<Message>,
    draft: String,
    draft_serial: u64,
    linked: BTreeMap<String, SharedDraft>,
    serial: u64,
}
impl Room {
    fn ready(&self) -> Result<()> {
        if self.removed {
            return Err(Error::Denied);
        }
        if !self.verified {
            return Err(Error::Unverified);
        }
        if self.waiting || self.contacts.len() < 2 {
            return Err(Error::NotReady);
        }
        Ok(())
    }
    fn notice(&mut self, code: &str, device: &str) {
        self.notices.push(Notice {
            time: now(),
            epoch: self.epoch,
            code: code.into(),
            device: device.into(),
        });
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Data {
    version: u8,
    device: String,
    snapshot: String,
    offers: BTreeMap<String, (u64, bool)>,
    used: Vec<String>,
    rooms: BTreeMap<String, Room>,
    archives: Vec<Archive>,
}
impl Drop for Data {
    fn drop(&mut self) {
        self.snapshot.zeroize();
        for room in self.rooms.values_mut() {
            room.draft.zeroize();
            for draft in room.linked.values_mut() {
                draft.text.zeroize()
            }
            room.inbox.read.zeroize();
            room.inbox.route.clear();
            for contact in room.contacts.values_mut() {
                contact.route.clear()
            }
            for item in &mut room.outbox {
                item.route.clear()
            }
            for message in &mut room.messages {
                message.forget()
            }
        }
    }
}
pub struct Client {
    vault: vault::Vault,
    data: Data,
    must_reopen: bool,
    // Ephemeral fairness only. The encrypted room outbox owns all retries.
    delivery_turns: BTreeMap<String, wire::DeliveryTurn>,
}
impl Client {
    pub fn unlock(root: &Path, account: &str, secret: &str, create: bool) -> Result<Self> {
        let (vault, plain) = vault::Vault::load(root, account, secret, create)?;
        let data = if let Some(plain) = plain {
            let data: Data = serde_json::from_slice(&plain).map_err(|_| Error::Locked)?;
            let mls = Self::restore_mls(&data)?;
            if data.version != 1 || data.device != identity(&mls) {
                return Err(Error::Locked);
            }
            for room in data.rooms.values().filter(|r| !r.removed) {
                let state = mls
                    .room_state(&canonical(&room.id, 32)?)
                    .map_err(|_| Error::Locked)?;
                if !state.active
                    || state.epoch != room.epoch
                    || room.comparison != membership::code(&state.comparison)
                {
                    return Err(Error::Locked);
                }
            }
            data
        } else {
            let mls = PersistentMlsClient::new(&random::<32>()?).map_err(|_| Error::Protocol)?;
            let data = Data {
                version: 1,
                device: identity(&mls),
                snapshot: bytes(&Zeroizing::new(
                    mls.snapshot().map_err(|_| Error::Protocol)?,
                )),
                offers: BTreeMap::new(),
                used: Vec::new(),
                rooms: BTreeMap::new(),
                archives: Vec::new(),
            };
            vault.write(&Zeroizing::new(
                serde_json::to_vec(&data).map_err(|_| Error::Storage)?,
            ))?;
            data
        };
        Ok(Self {
            vault,
            data,
            must_reopen: false,
            delivery_turns: BTreeMap::new(),
        })
    }
    fn restore_mls(data: &Data) -> Result<PersistentMlsClient> {
        let raw = Zeroizing::new(decode(&data.snapshot, 64 * 1024 * 1024)?);
        PersistentMlsClient::from_snapshot(&raw).map_err(|_| Error::Locked)
    }
    fn ensure(&self) -> Result<()> {
        if self.must_reopen {
            Err(Error::Reopen)
        } else {
            Ok(())
        }
    }
    fn transact<T>(
        &mut self,
        op: impl FnOnce(&mut Data, &mut PersistentMlsClient) -> Result<T>,
    ) -> Result<T> {
        self.ensure()?;
        let mut mls = Self::restore_mls(&self.data)?;
        let mut staged = self.data.clone();
        let result = op(&mut staged, &mut mls)?;
        let at = now();
        for room in staged.rooms.values_mut() {
            room.trim_controls(at);
        }
        staged.snapshot.zeroize();
        staged.snapshot = bytes(&Zeroizing::new(
            mls.snapshot().map_err(|_| Error::Protocol)?,
        ));
        let raw = Zeroizing::new(serde_json::to_vec(&staged).map_err(|_| Error::Storage)?);
        if let Err(error) = self.vault.write(&raw) {
            self.must_reopen = error == Error::Reopen;
            return Err(error);
        }
        self.data = staged;
        Ok(result)
    }
    fn edit<T>(
        &mut self,
        id: &str,
        op: impl FnOnce(&mut Room, &mut PersistentMlsClient) -> Result<T>,
    ) -> Result<T> {
        self.transact(|state, mls| op(state.rooms.get_mut(id).ok_or(Error::Missing)?, mls))
    }
    fn get(&self, id: &str) -> Result<&Room> {
        self.ensure()?;
        self.data.rooms.get(id).ok_or(Error::Missing)
    }
    pub fn list(&self) -> Result<Value> {
        self.ensure()?;
        let rooms=self.data.rooms.values().map(|r| json!({"id":r.id,"title":r.title,"count":r.messages.len(),"pending":r.outbox.len(),"waiting":r.waiting,"removed":r.removed,"verified":r.verified,"personal":r.personal})).collect::<Vec<_>>();
        Ok(
            json!({"device":self.data.device,"rooms":rooms,"archives":self.data.archives.iter().map(|a|a.summary()).collect::<Vec<_>>()}),
        )
    }
    pub fn view(&self, id: &str, query: &str) -> Result<Value> {
        let r = self.get(id)?;
        if query.len() > 512 {
            return Err(Error::Limit);
        }
        let needle = query.trim().to_lowercase();
        let messages = r
            .messages
            .iter()
            .filter(|m| needle.is_empty() || m.matches(&needle))
            .map(|m| m.view(r))
            .collect::<Vec<_>>();
        let members = r
            .contacts
            .iter()
            .map(|(key, c)| json!({"key":key,"label":c.label,"since":c.since,"retry":r.can_redeliver(&self.data.device,key)}))
            .collect::<Vec<_>>();
        Ok(
            json!({"id":id,"title":r.title,"owner":r.owner,"personal":r.personal,"members":members,"epoch":r.epoch,
            "comparison":r.comparison,"verified":r.verified,"waiting":r.waiting,"removed":r.removed,"notices":r.notices,
            "pending":r.outbox.len(),"messages":messages,"draft":r.draft,"serial":r.draft_serial,"linked":r.linked,"ready":r.ready().is_ok(),
            "invitation":r.invitation.as_ref().map(|v|&v.transfer),"invited":r.invitation.as_ref().map(|v|&v.device)}),
        )
    }
}
#[cfg(test)]
mod tests;
