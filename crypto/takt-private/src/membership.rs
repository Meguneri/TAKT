use super::*;
use std::collections::BTreeSet;

const TTL: u64 = 24 * 60 * 60;
const MAX_DEVICES: usize = 16;
const MAX_TRANSFER: usize = 512 * 1024;

// The relay may acknowledge a control frame and later lose it. Keep only the
// original sealed delivery, never an MLS snapshot, secret, or application body.
// A retry is explicit and scoped to the same current device and mailbox.
const RECOVERY_SECONDS: u64 = 45 * 24 * 60 * 60;
const RECOVERY_PER_DEVICE: usize = 16;
const RECOVERY_BYTES: usize = 1024 * 1024;
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ControlDelivery {
    recipient: String,
    mailbox: String,
    expires: u64,
    frame: Envelope,
}

impl Room {
    pub(super) fn trim_controls(&mut self, at: u64) {
        self.controls.retain(|saved| {
            saved.expires > at
                && !self.removed
                && self
                    .contacts
                    .get(&saved.recipient)
                    .is_some_and(|c| c.route.id == saved.mailbox)
        });
    }

    fn remember_controls(&mut self, first: usize) {
        let expires = now().saturating_add(RECOVERY_SECONDS);
        for pending in self.outbox.iter().skip(first) {
            let recipient = &pending.recipient;
            if self
                .controls
                .iter()
                .filter(|saved| saved.recipient == *recipient)
                .count()
                >= RECOVERY_PER_DEVICE
            {
                if let Some(index) = self
                    .controls
                    .iter()
                    .position(|saved| saved.recipient == *recipient)
                {
                    self.controls.remove(index);
                }
            }
            self.controls.push_back(ControlDelivery {
                recipient: recipient.clone(),
                mailbox: pending.route.id.clone(),
                expires,
                frame: pending.frame.clone(),
            });
        }
        let mut bytes: usize = self.controls.iter().map(|saved| saved.frame.size).sum();
        while bytes > RECOVERY_BYTES {
            let Some(oldest) = self.controls.pop_front() else {
                break;
            };
            bytes -= oldest.frame.size;
        }
    }

    fn queue_commit(&mut self, commit: &[u8]) -> Result<()> {
        let first = self.outbox.len();
        self.enqueue(&self.targets(&self.owner), 0, commit, "")?;
        self.remember_controls(first);
        Ok(())
    }

    pub(super) fn can_redeliver(&self, me: &str, device: &str) -> bool {
        if self.removed
            || me == device
            || (me != self.owner && (!self.waiting || device != self.owner))
        {
            return false;
        }
        let Some(contact) = self.contacts.get(device) else {
            return false;
        };
        let at = now();
        self.controls.iter().any(|saved| {
            saved.recipient == device && saved.mailbox == contact.route.id && saved.expires > at
        }) && !self
            .outbox
            .iter()
            .any(|pending| pending.recipient == device)
    }
}

impl Client {
    pub fn redeliver_membership(&mut self, id: &str, device: &str) -> Result<usize> {
        self.edit(id, |room, mls| {
            room.trim_controls(now());
            if !room.can_redeliver(&identity(mls), device) {
                return Err(Error::Denied);
            }
            let route = &room.contacts.get(device).ok_or(Error::Denied)?.route;
            let before = room.outbox.len();
            let mut queued: usize = room.outbox.iter().map(|f| f.frame.size).sum();
            for saved in room
                .controls
                .iter()
                .filter(|saved| saved.recipient == device)
            {
                queued += saved.frame.size;
                if room.outbox.len() >= wire::MAX_PENDING || queued > wire::MAX_PENDING_BYTES {
                    return Err(Error::Limit);
                }
                room.outbox.push_back(Pending {
                    recipient: device.into(),
                    route: route.clone(),
                    frame: saved.frame.clone(),
                    event: String::new(),
                });
            }
            room.notice("membership_retry", device);
            Ok(room.outbox.len() - before)
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Transfer {
    pub packet: String,
    pub comparison: String,
}
pub(super) fn code(raw: &[u8]) -> String {
    raw.chunks(2)
        .map(|chunk| chunk.iter().map(|b| format!("{b:02X}")).collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}
fn matches_code(actual: &str, entered: &str) -> Result<()> {
    let clean = |s: &str| s.replace([' ', '-'], "").to_ascii_uppercase();
    if entered.len() > 96 || actual.is_empty() || clean(actual) != clean(entered) {
        return Err(Error::Unverified);
    }
    Ok(())
}
impl Transfer {
    fn from_packet(packet: String) -> Self {
        let comparison = code(&Sha256::digest(packet.as_bytes())[..16]);
        Self { packet, comparison }
    }
    fn new(payload: &impl Serialize) -> Result<Self> {
        let raw = serde_json::to_vec(payload).map_err(|_| Error::Invalid)?;
        if raw.len() > MAX_TRANSFER {
            return Err(Error::Limit);
        }
        Ok(Self::from_packet(format!("takt1.{}", bytes(&raw))))
    }
    fn read<T: for<'de> Deserialize<'de>>(packet: &str, confirmation: &str) -> Result<T> {
        if packet.len() > MAX_TRANSFER * 2 {
            return Err(Error::Limit);
        }
        matches_code(
            &Self::from_packet(packet.to_owned()).comparison,
            confirmation,
        )?;
        let encoded = packet.strip_prefix("takt1.").ok_or(Error::Invalid)?;
        serde_json::from_slice(&decode(encoded, MAX_TRANSFER)?).map_err(|_| Error::Invalid)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Offer {
    package: String,
    expires: u64,
    personal: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Acceptance {
    offer: String,
    welcome: String,
    tree: String,
    bootstrap: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Invitation {
    pub device: String,
    pub label: String,
    pub transfer: Transfer,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Contact {
    pub label: String,
    pub since: u64,
    pub route: Route,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Bootstrap {
    offer: String,
    title: String,
    label: String,
    personal: bool,
    contacts: BTreeMap<String, Contact>,
}
fn check(
    contacts: &BTreeMap<String, Contact>,
    keys: &[Vec<u8>],
    extra: Option<&str>,
) -> Result<()> {
    let mut routes = BTreeSet::new();
    if keys.len() > MAX_DEVICES || contacts.len() + usize::from(extra.is_some()) != keys.len() {
        return Err(Error::Conflict);
    }
    for key in keys {
        let key = bytes(key);
        if Some(key.as_str()) == extra {
            continue;
        }
        let contact = contacts.get(&key).ok_or(Error::Conflict)?;
        label(&contact.label)?;
        contact.route.check()?;
        if !routes.insert(&contact.route.id) {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}
impl Room {
    fn create(id: String, title: String, owner: String, personal: bool, inbox: Inbox) -> Self {
        Self {
            id,
            title,
            owner,
            personal,
            inbox,
            contacts: BTreeMap::new(),
            epoch: 0,
            comparison: String::new(),
            verified: false,
            waiting: true,
            removed: false,
            invitation: None,
            notices: Vec::new(),
            outbox: VecDeque::new(),
            controls: VecDeque::new(),
            processed: VecDeque::new(),
            retry_cursor: 0,
            messages: Vec::new(),
            draft: String::new(),
            draft_serial: 0,
            linked: BTreeMap::new(),
            serial: 0,
        }
    }
    fn set_epoch(
        &mut self,
        mls: &PersistentMlsClient,
        verified: bool,
    ) -> Result<takt_mls::RoomState> {
        let room = mls
            .room_state(&canonical(&self.id, 32)?)
            .map_err(|_| Error::Protocol)?;
        if !room.active
            || room.members.len() > MAX_DEVICES
            || !room.members.iter().any(|key| bytes(key) == self.owner)
        {
            return Err(Error::Conflict);
        }
        self.epoch = room.epoch;
        self.comparison = code(&room.comparison);
        self.verified = verified;
        Ok(room)
    }
    fn publish(&mut self, mls: &mut PersistentMlsClient) -> Result<()> {
        let room = self.set_epoch(mls, true)?;
        check(&self.contacts, &room.members, None)?;
        let targets = self.targets(&self.owner);
        if !targets.is_empty() {
            let first = self.outbox.len();
            self.send_packet(mls, &Packet::Roster(self.contacts.clone()), &targets, "")?;
            self.remember_controls(first);
        }
        self.waiting = false;
        Ok(())
    }
    pub(super) fn receive(&mut self, mls: &mut PersistentMlsClient, payload: &[u8]) -> Result<()> {
        let id = canonical(&self.id, 32)?;
        let owner = canonical(&self.owner, 32)?;
        let me = identity(mls);
        match mls
            .receive_room(&id, &owner, payload)
            .map_err(|_| Error::Protocol)?
        {
            Authenticated::Epoch { removed: true } => {
                self.epoch += 1;
                self.verified = false;
                self.removed = true;
                self.comparison.clear();
                self.waiting = false;
                self.outbox.clear();
                self.draft.zeroize();
                self.notice("revoked", &me);
                Ok(())
            }
            Authenticated::Epoch { removed: false } => {
                let state = self.set_epoch(mls, false)?;
                self.waiting = true;
                let previous: Vec<_> = self.contacts.keys().cloned().collect();
                for key in previous {
                    if !state.members.iter().any(|member| bytes(member) == key) {
                        self.contacts.remove(&key);
                        self.notice("removed", &key);
                        self.outbox.retain(|p| p.recipient != key);
                    }
                }
                self.notice("check_epoch", "");
                Ok(())
            }
            Authenticated::Message {
                author,
                bytes: payload,
            } => {
                let sender = bytes(&author);
                let packet: Packet =
                    serde_json::from_slice(&Zeroizing::new(payload)).map_err(|_| Error::Invalid)?;
                match packet {
                    Packet::Bind(route) if me == self.owner && self.waiting => {
                        route.check()?;
                        let pending = self.invitation.take().ok_or(Error::NotReady)?;
                        if pending.device != sender || self.contacts.contains_key(&sender) {
                            return Err(Error::Denied);
                        }
                        self.contacts.insert(
                            sender.clone(),
                            Contact {
                                label: pending.label,
                                since: now(),
                                route,
                            },
                        );
                        self.publish(mls)?;
                        self.notice("added", &sender);
                        Ok(())
                    }
                    Packet::Roster(contacts) if sender == self.owner && self.waiting => {
                        let state = mls.room_state(&id).map_err(|_| Error::Protocol)?;
                        check(&contacts, &state.members, None)?;
                        if contacts.get(&me).map(|c| &c.route) != Some(&self.inbox.route) {
                            return Err(Error::Conflict);
                        }
                        // A membership change cannot silently replace another device's address.
                        for (key, current) in &self.contacts {
                            if contacts.get(key).map(|c| &c.route) != Some(&current.route) {
                                return Err(Error::Conflict);
                            }
                        }
                        for key in contacts.keys() {
                            if !self.contacts.contains_key(key) {
                                self.notice("added", key)
                            }
                        }
                        self.controls.clear(); // The initial binding was received.
                        self.contacts = contacts;
                        self.waiting = false;
                        self.notice("roster", &sender);
                        Ok(())
                    }
                    Packet::LinkedDraft {
                        room,
                        text: body,
                        revision,
                    } if self.personal => {
                        self.ready()?;
                        if !self.contacts.contains_key(&sender) {
                            return Err(Error::Denied);
                        }
                        canonical(&room, 32)?;
                        text(&body)?;
                        let key = format!("{room}.{sender}");
                        if self
                            .linked
                            .get(&key)
                            .is_some_and(|d| d.revision >= revision)
                        {
                            return Ok(());
                        }
                        if self.linked.len() >= 128 && !self.linked.contains_key(&key) {
                            return Err(Error::Limit);
                        }
                        self.linked.insert(
                            key,
                            SharedDraft {
                                room,
                                author: sender,
                                text: body,
                                revision,
                            },
                        );
                        Ok(())
                    }
                    Packet::Event(event) => {
                        if self.waiting || !self.verified || !self.contacts.contains_key(&sender) {
                            return Err(Error::Waiting);
                        }
                        self.apply(mls, &sender, event, false)
                    }
                    _ => Err(Error::Denied),
                }
            }
        }
    }
}

impl Client {
    pub fn offer(&mut self, personal: bool) -> Result<Transfer> {
        self.transact(|data, mls| {
            data.offers.retain(|_, (expiration, _)| *expiration > now());
            if data.offers.len() >= 8 {
                return Err(Error::Limit);
            }
            let package = mls
                .generate_key_packages(1)
                .map_err(|_| Error::Protocol)?
                .pop()
                .ok_or(Error::Protocol)?;
            let expires = now() + TTL;
            let offer = Transfer::new(&Offer {
                package: bytes(&package),
                expires,
                personal,
            })?;
            data.offers
                .insert(digest(offer.packet.as_bytes()), (expires, personal));
            Ok(offer)
        })
    }
    pub fn cancel_offer(&mut self, packet: &str) -> Result<()> {
        self.transact(|data, _| {
            data.offers
                .remove(&digest(packet.as_bytes()))
                .ok_or(Error::Missing)?;
            Ok(())
        })
    }
    pub fn create(
        &mut self,
        title: &str,
        alias: &str,
        personal: bool,
        relay: &dyn Relay,
    ) -> Result<String> {
        label(title)?;
        label(alias)?;
        self.ensure()?;
        if self.data.rooms.len() >= 64 {
            return Err(Error::Limit);
        }
        let inbox = Inbox::new(relay)?;
        self.transact(|data, mls| {
            let raw = random::<32>()?;
            let id = bytes(&raw);
            mls.create_group(&raw).map_err(|_| Error::Protocol)?;
            let mut r = Room::create(
                id.clone(),
                title.into(),
                data.device.clone(),
                personal,
                inbox,
            );
            r.contacts.insert(
                data.device.clone(),
                Contact {
                    label: alias.into(),
                    since: now(),
                    route: r.inbox.route.clone(),
                },
            );
            r.set_epoch(mls, true)?;
            r.waiting = false;
            r.notice("boundary", &data.device);
            data.rooms.insert(id.clone(), r);
            Ok(id)
        })
    }
    pub fn invite(
        &mut self,
        id: &str,
        packet: &str,
        confirmation: &str,
        alias: &str,
    ) -> Result<Transfer> {
        label(alias)?;
        let offer: Offer = Transfer::read(packet, confirmation)?;
        if offer.expires <= now() || offer.expires > now() + TTL + 300 {
            return Err(Error::Expired);
        }
        let pkg = decode(&offer.package, 65536)?;
        let request = digest(packet.as_bytes());
        self.transact(|data, mls| {
            if data.used.contains(&digest(&pkg)) {
                return Err(Error::Conflict);
            }
            let r = data.rooms.get_mut(id).ok_or(Error::Missing)?;
            if data.device != r.owner || r.personal != offer.personal {
                return Err(Error::Denied);
            }
            if r.waiting || !r.outbox.is_empty() {
                return Err(Error::NotReady);
            }
            if r.contacts.len() >= MAX_DEVICES {
                return Err(Error::Limit);
            }
            let device = bytes(&mls.package_identity(&pkg).map_err(|_| Error::Protocol)?);
            if r.contacts.contains_key(&device) {
                return Err(Error::Exists);
            }
            let room_id = canonical(id, 32)?;
            let add = mls
                .add_member(&room_id, &pkg)
                .map_err(|_| Error::Protocol)?;
            let state = r.set_epoch(mls, true)?;
            check(&r.contacts, &state.members, Some(&device))?;
            r.queue_commit(&add.commit)?;
            let first = Packet::Start(Bootstrap {
                offer: request.clone(),
                title: r.title.clone(),
                label: alias.to_owned(),
                personal: r.personal,
                contacts: r.contacts.clone(),
            });
            let bootstrap = mls
                .encrypt(
                    &room_id,
                    &Zeroizing::new(serde_json::to_vec(&first).map_err(|_| Error::Invalid)?),
                )
                .map_err(|_| Error::Protocol)?;
            let transfer = Transfer::new(&Acceptance {
                offer: request,
                welcome: bytes(&add.welcome),
                tree: bytes(&add.ratchet_tree),
                bootstrap: bytes(&bootstrap),
            })?;
            r.invitation = Some(Invitation {
                device: device.clone(),
                label: alias.into(),
                transfer: transfer.clone(),
            });
            r.waiting = true;
            r.notice("invited", &device);
            data.used.push(digest(&pkg));
            Ok(transfer)
        })
    }
    pub fn join(
        &mut self,
        packet: &str,
        confirmation: &str,
        personal: bool,
        relay: &dyn Relay,
    ) -> Result<String> {
        let accept: Acceptance = Transfer::read(packet, confirmation)?;
        self.transact(|data, mls| {
            if data.rooms.len() >= 64 {
                return Err(Error::Limit);
            }
            let (expires, purpose) = data.offers.remove(&accept.offer).ok_or(Error::Missing)?;
            if personal != purpose {
                return Err(Error::Denied);
            }
            if expires <= now() {
                return Err(Error::Expired);
            }
            let raw = mls
                .join_group(
                    &decode(&accept.welcome, MAX_TRANSFER)?,
                    &decode(&accept.tree, MAX_TRANSFER)?,
                )
                .map_err(|_| Error::Protocol)?;
            let id = bytes(&raw);
            if raw.len() != 32 || data.rooms.contains_key(&id) {
                return Err(Error::Conflict);
            }
            let Authenticated::Message {
                author,
                bytes: message,
            } = mls
                .receive_room(&raw, &[], &decode(&accept.bootstrap, MAX_TRANSFER)?)
                .map_err(|_| Error::Protocol)?
            else {
                return Err(Error::Protocol);
            };
            let Packet::Start(info) =
                serde_json::from_slice(&Zeroizing::new(message)).map_err(|_| Error::Invalid)?
            else {
                return Err(Error::Invalid);
            };
            label(&info.title)?;
            label(&info.label)?;
            let owner = bytes(&author);
            if info.offer != accept.offer || info.personal != personal || owner == data.device {
                return Err(Error::Conflict);
            }
            let state = mls.room_state(&raw).map_err(|_| Error::Protocol)?;
            check(&info.contacts, &state.members, Some(&data.device))?;
            let route = info
                .contacts
                .get(&owner)
                .ok_or(Error::Conflict)?
                .route
                .clone();
            let inbox = Inbox::new(relay)?;
            let mut r = Room::create(id.clone(), info.title, owner.clone(), personal, inbox);
            r.contacts = info.contacts;
            r.contacts.insert(
                data.device.clone(),
                Contact {
                    label: info.label,
                    since: now(),
                    route: r.inbox.route.clone(),
                },
            );
            r.set_epoch(mls, true)?;
            r.notice("boundary", &owner);
            let first = r.outbox.len();
            r.send_packet(
                mls,
                &Packet::Bind(r.inbox.route.clone()),
                &[(owner, route)],
                "",
            )?;
            r.remember_controls(first);
            data.rooms.insert(id.clone(), r);
            Ok(id)
        })
    }
    pub fn verify(&mut self, id: &str, confirmation: &str) -> Result<()> {
        self.edit(id, |r, _| {
            if r.waiting || r.removed {
                return Err(Error::NotReady);
            }
            matches_code(&r.comparison, confirmation)?;
            r.verified = true;
            r.notice("verified", "");
            Ok(())
        })
    }
    pub fn rotate(&mut self, id: &str) -> Result<()> {
        self.edit(id, |r, mls| {
            if r.owner != identity(mls) {
                return Err(Error::Denied);
            }
            r.ready()?;
            if !r.outbox.is_empty() {
                return Err(Error::NotReady);
            }
            let commit = mls
                .rotate(&canonical(id, 32)?)
                .map_err(|_| Error::Protocol)?;
            r.queue_commit(&commit)?;
            r.publish(mls)?;
            r.notice("rotated", "");
            Ok(())
        })
    }
    pub fn revoke(&mut self, id: &str, device: &str) -> Result<()> {
        self.edit(id, |r, mls| {
            if r.owner != identity(mls) || device == r.owner {
                return Err(Error::Denied);
            }
            if r.invitation.as_ref().is_some_and(|p| p.device != device) {
                return Err(Error::NotReady);
            }
            let commit = mls
                .revoke(&canonical(id, 32)?, &canonical(device, 32)?)
                .map_err(|_| Error::Protocol)?;
            r.outbox.retain(|p| p.recipient != device);
            r.queue_commit(&commit)?;
            r.contacts.remove(device);
            r.invitation = None;
            r.publish(mls)?;
            r.notice("removed", device);
            Ok(())
        })
    }
}
