//! The only network interface used by rooms. Read capabilities are never
//! shared. A private MLS message, commit and attachment chunk all use the same
//! opaque, recipient-specific fixed-size relay envelope.
use super::*;
use std::collections::BTreeSet;
use std::time::{Duration, Instant};

const CLASSES: [usize; 6] = [1024, 4096, 16384, 65536, 262144, 1048576];
pub(super) const MAX_PENDING: usize = 4096;
pub(super) const MAX_PENDING_BYTES: usize = 24 * 1024 * 1024;
const HEADER: usize = 5;
const AEAD: usize = 12 + 16;
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Mailbox {
    pub id: String,
    pub read: String,
    pub write: String,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Route {
    pub id: String,
    write: String,
    wrapping: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Inbox {
    pub route: Route,
    pub read: String,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub id: String,
    pub ciphertext: String,
    pub size: usize,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Pending {
    pub recipient: String,
    pub route: Route,
    pub frame: Envelope,
    pub event: String,
}

pub trait Relay {
    fn register(&self) -> Result<Mailbox>;
    fn upload(&self, mailbox: &str, write: &str, frame: &Envelope) -> Result<()>;
    /// Monotone cursor within a single poll. Unacknowledged envelopes stay
    /// visible to the next poll after network interruptions or missing epochs.
    fn page(&self, mailbox: &str, read: &str, after: u64) -> Result<Vec<(u64, Envelope)>>;
    fn erase(&self, mailbox: &str, read: &str, envelope: &str) -> Result<()>;
}

impl Inbox {
    pub(super) fn new(relay: &dyn Relay) -> Result<Self> {
        let mailbox = relay.register()?;
        canonical(&mailbox.read, 32)?;
        let route = Route {
            id: mailbox.id,
            write: mailbox.write,
            wrapping: bytes(&random::<32>()?),
        };
        route.check()?;
        if route.write == mailbox.read {
            return Err(Error::Invalid);
        }
        Ok(Self {
            route,
            read: mailbox.read,
        })
    }
}
impl Route {
    pub fn check(&self) -> Result<()> {
        for field in [&self.id, &self.write, &self.wrapping] {
            canonical(field, 32)?;
        }
        Ok(())
    }
    fn aad(&self, id: &str) -> Vec<u8> {
        [
            b"Takt inbox 1".as_slice(),
            self.id.as_bytes(),
            id.as_bytes(),
        ]
        .concat()
    }
    pub fn wrap(&self, tag: u8, payload: &[u8]) -> Result<Envelope> {
        let size = CLASSES
            .into_iter()
            .find(|s| payload.len() <= s - HEADER - AEAD)
            .ok_or(Error::Limit)?;
        let id = bytes(&random::<16>()?);
        let mut padded = Zeroizing::new(vec![0u8; size - AEAD]);
        padded[0] = tag;
        padded[1..5].copy_from_slice(&(payload.len() as u32).to_be_bytes());
        padded[HEADER..HEADER + payload.len()].copy_from_slice(payload);
        getrandom::fill(&mut padded[HEADER + payload.len()..]).map_err(|_| Error::Storage)?;
        let ciphertext = bytes(&vault::seal(
            &Zeroizing::new(canonical(&self.wrapping, 32)?),
            &self.aad(&id),
            &padded,
        )?);
        Ok(Envelope {
            id,
            ciphertext,
            size,
        })
    }
    pub fn unwrap(&self, frame: &Envelope) -> Result<(u8, Zeroizing<Vec<u8>>)> {
        if !CLASSES.contains(&frame.size) {
            return Err(Error::Invalid);
        }
        canonical(&frame.id, 16)?;
        let cipher = canonical(&frame.ciphertext, frame.size)?;
        let plain = vault::open(
            &Zeroizing::new(canonical(&self.wrapping, 32)?),
            &self.aad(&frame.id),
            &cipher,
        )
        .map_err(|_| Error::Invalid)?;
        if plain.len() < HEADER || plain[0] > 1 {
            return Err(Error::Invalid);
        }
        let len = u32::from_be_bytes(plain[1..5].try_into().map_err(|_| Error::Invalid)?) as usize;
        if len == 0 || len > plain.len() - HEADER {
            return Err(Error::Invalid);
        }
        Ok((
            plain[0],
            Zeroizing::new(plain[HEADER..HEADER + len].to_vec()),
        ))
    }
}
impl Room {
    pub fn enqueue(
        &mut self,
        targets: &[(String, Route)],
        tag: u8,
        data: &[u8],
        event: &str,
    ) -> Result<()> {
        if self.outbox.len() + targets.len() > MAX_PENDING {
            return Err(Error::Limit);
        }
        let mut queued: usize = self.outbox.iter().map(|f| f.frame.size).sum();
        for (recipient, route) in targets {
            let frame = route.wrap(tag, data)?;
            queued += frame.size;
            if queued > MAX_PENDING_BYTES {
                return Err(Error::Limit);
            }
            self.outbox.push_back(Pending {
                recipient: recipient.clone(),
                route: route.clone(),
                frame,
                event: event.into(),
            });
        }
        Ok(())
    }
    pub fn targets(&self, me: &str) -> Vec<(String, Route)> {
        self.contacts
            .iter()
            .filter(|(key, _)| *key != me)
            .map(|(key, c)| (key.clone(), c.route.clone()))
            .collect()
    }
    pub fn send_packet(
        &mut self,
        mls: &mut PersistentMlsClient,
        body: &Packet,
        targets: &[(String, Route)],
        id: &str,
    ) -> Result<()> {
        if targets.is_empty() {
            return Err(Error::NotReady);
        }
        let payload = Zeroizing::new(serde_json::to_vec(&body).map_err(|_| Error::Invalid)?);
        if payload.len() > 500_000 {
            return Err(Error::Limit);
        }
        let encrypted = mls
            .encrypt(&canonical(&self.id, 32)?, &payload)
            .map_err(|_| Error::Protocol)?;
        self.enqueue(targets, 0, &encrypted, id)
    }
}

#[derive(Default, Serialize)]
pub struct SyncReport {
    pub sent: usize,
    pub applied: usize,
    pub retried: usize,
    pub deferred: usize,
    pub offline: bool,
    pub inbox_unavailable: bool,
    pub recipient_unavailable: bool,
    pub queue_full: bool,
    pub more: bool,
}
#[derive(Default)]
pub(super) struct DeliveryTurn {
    recipient: Option<String>,
    receive_first: bool,
}

// Check deadlines between retries and pages, without interrupting durable
// writes. The first received frame can finish even on a slow connection.
struct Batch {
    uploads: usize,
    downloads: usize,
    pages: usize,
    bytes: usize,
    period: Duration,
}
const ACTIVE: Batch = Batch {
    uploads: 64,
    downloads: 64,
    pages: 8,
    bytes: 4 * 1024 * 1024,
    period: Duration::from_secs(4),
};
const SECONDARY: Batch = Batch {
    uploads: 3,
    downloads: 4,
    pages: 1,
    bytes: 1024 * 1024,
    period: Duration::from_secs(1),
};

impl Client {
    // One secondary room per call. Never send several addresses together,
    // accept the relay's choice of room, or visit a removed room. Only the
    // unlocked session holds the cursor. Advance it even on a transient error.
    pub(super) fn sync_next(
        &mut self,
        relay: &dyn Relay,
        excluding: Option<&str>,
        cursor: &mut Option<String>,
    ) -> Result<Option<SyncReport>> {
        self.ensure()?;
        if let Some(active) = excluding {
            self.get(active)?;
        }
        let eligible = self
            .data
            .rooms
            .values()
            .filter(|r| !r.removed && Some(r.id.as_str()) != excluding);
        let Some(room) = eligible
            .clone()
            .find(|r| cursor.as_ref().is_none_or(|last| &r.id > last))
            .or_else(|| eligible.into_iter().next())
        else {
            *cursor = None;
            return Ok(None);
        };
        let id = room.id.clone();
        *cursor = Some(id.clone());
        self.sync_batch(&id, relay, SECONDARY).map(Some)
    }

    // Never publish or acknowledge an envelope before the local write.
    // The entire pending ciphertext including its random ID survives a retry.
    pub fn sync(&mut self, id: &str, relay: &dyn Relay) -> Result<SyncReport> {
        self.sync_batch(id, relay, ACTIVE)
    }

    fn sync_batch(&mut self, id: &str, relay: &dyn Relay, batch: Batch) -> Result<SyncReport> {
        let started = Instant::now();
        let mut report = SyncReport::default();
        if self.get(id)?.removed {
            return Ok(report);
        }
        let mut delivered = BTreeSet::new();
        let mut turn = self.delivery_turns.remove(id).unwrap_or_default();
        // A slow receiver must not block the others or the next inbound poll.
        // Rotate recipients, keeping strict FIFO within each device. Stop a
        // lane at its first failure until the next batch.
        if !turn.receive_first && !self.get(id)?.outbox.is_empty() {
            let mut by_recipient: BTreeMap<&str, VecDeque<&Pending>> = BTreeMap::new();
            for pending in &self.get(id)?.outbox {
                by_recipient
                    .entry(&pending.recipient)
                    .or_default()
                    .push_back(pending);
            }
            let mut lanes: VecDeque<_> = by_recipient.into_iter().collect();
            if let Some(last) = &turn.recipient {
                let count = lanes
                    .iter()
                    .take_while(|(who, _)| *who <= last.as_str())
                    .count();
                lanes.rotate_left(count);
            }
            for _ in 0..batch.uploads {
                if started.elapsed() >= batch.period {
                    break;
                }
                let Some((recipient, mut queue)) = lanes.pop_front() else {
                    break;
                };
                let Some(pending) = queue.pop_front() else {
                    continue;
                };
                turn.recipient = Some(recipient.to_owned());
                if let Err(error) =
                    relay.upload(&pending.route.id, &pending.route.write, &pending.frame)
                {
                    report.offline = true;
                    report.recipient_unavailable |= error == Error::Missing;
                    report.queue_full |= error == Error::Busy;
                    continue;
                }
                delivered.insert(pending.frame.id.clone());
                if !queue.is_empty() {
                    lanes.push_back((recipient, queue))
                }
            }
        }
        if !delivered.is_empty() {
            self.edit(id, |room, _| {
                room.outbox.retain(|p| !delivered.contains(&p.frame.id));
                Ok(())
            })?;
            report.sent = delivered.len();
        }
        turn.receive_first = !turn.receive_first && started.elapsed() >= batch.period;
        if !self.get(id)?.outbox.is_empty() || turn.receive_first {
            self.delivery_turns.insert(id.to_owned(), turn);
        }
        let inbox = self.get(id)?.inbox.clone();
        let mut cursor = self.get(id)?.retry_cursor;
        let mut remaining = batch.downloads;
        let mut bytes_left = batch.bytes;
        let mut pages = 0;
        'poll: loop {
            if started.elapsed() >= batch.period {
                report.more = true;
                break;
            }
            let frames = match relay.page(&inbox.route.id, &inbox.read, cursor) {
                Ok(batch) => batch,
                Err(error) => {
                    report.offline = true;
                    report.inbox_unavailable = error == Error::Missing;
                    break;
                }
            };
            if frames.is_empty() {
                cursor = 0;
                break;
            }
            pages += 1;
            if frames.len() > 50 {
                return Err(Error::Invalid);
            }
            for (sequence, frame) in frames {
                if sequence <= cursor {
                    return Err(Error::Invalid);
                }
                if remaining == 0
                    || frame.size > bytes_left
                    || (remaining < batch.downloads && started.elapsed() >= batch.period)
                {
                    report.more = true;
                    break 'poll;
                }
                cursor = sequence;
                remaining -= 1;
                bytes_left -= frame.size;
                if self.get(id)?.processed.contains(&frame.id) {
                    report.retried += 1;
                } else {
                    let processed = self.edit(id, |room, mls| {
                        let (tag, payload) = room.inbox.route.unwrap(&frame)?;
                        if tag == 0 {
                            room.receive(mls, &payload)?;
                        } else {
                            room.accept_chunk(mls, &payload)?;
                        }
                        if room.processed.len() >= 4096 {
                            room.processed.pop_front();
                        }
                        room.processed.push_back(frame.id.clone());
                        Ok(())
                    });
                    match processed {
                        Ok(()) => report.applied += 1,
                        Err(Error::Storage | Error::Limit | Error::Reopen) => {
                            return processed.map(|_| report)
                        }
                        Err(_) => {
                            report.deferred += 1;
                            continue;
                        }
                    }
                }
                if relay
                    .erase(&inbox.route.id, &inbox.read, &frame.id)
                    .is_err()
                {
                    report.offline = true;
                }
                if self.get(id)?.removed {
                    cursor = 0;
                    break 'poll;
                }
            }
            if pages >= batch.pages {
                report.more = true;
                break;
            }
        }
        if !report.more {
            cursor = 0
        }
        if self.get(id)?.retry_cursor != cursor {
            self.edit(id, |room, _| {
                room.retry_cursor = cursor;
                Ok(())
            })?;
        }
        report.more |= !self.get(id)?.outbox.is_empty();
        Ok(report)
    }
}
impl Route {
    pub(super) fn clear(&mut self) {
        self.write.zeroize();
        self.wrapping.zeroize()
    }
}
