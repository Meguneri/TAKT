use super::*;
const PART: usize = 192 * 1024;
const MAX_FILE: usize = 4 * 1024 * 1024;
const MAX_PREVIEW: usize = 96 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Upload {
    pub name: String,
    pub data: String,
    pub preview: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Post {
        text: String,
        reply: Option<String>,
        file: Option<Upload>,
    },
    Edit {
        target: String,
        text: String,
    },
    Delete {
        target: String,
    },
    React {
        target: String,
        emoji: Option<String>,
    },
    Read {
        target: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Event {
    version: u8,
    id: String,
    time: u64,
    serial: u64,
    kind: Kind,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Kind {
    Post {
        text: String,
        reply: Option<String>,
        files: Vec<Descriptor>,
    },
    Edit {
        target: String,
        text: String,
    },
    Delete {
        target: String,
    },
    React {
        target: String,
        emoji: Option<String>,
    },
    Receipt {
        target: String,
        read: bool,
    },
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Descriptor {
    id: String,
    name: String,
    length: usize,
    key: String,
    sha256: String,
    parts: Vec<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct Blob {
    meta: Descriptor,
    // The vault encrypts partial chunks. Expose nothing until complete and verified.
    parts: Vec<Option<String>>,
}
impl Descriptor {
    fn validate(&self, preview: bool) -> Result<()> {
        canonical(&self.id, 16)?;
        canonical(&self.key, 32)?;
        canonical(&self.sha256, 32)?;
        label(&self.name)?;
        if self.name.contains(['\\', '/'])
            || matches!(self.name.as_str(), "." | "..")
            || self.length == 0
            || self.length > if preview { MAX_PREVIEW } else { MAX_FILE }
            || self.parts.len() != self.length.div_ceil(PART)
        {
            return Err(Error::Invalid);
        }
        for hash in &self.parts {
            canonical(hash, 32)?;
        }
        Ok(())
    }
    fn build(name: String, plain: &[u8], preview: bool) -> Result<(Self, Vec<Vec<u8>>)> {
        let key = Zeroizing::new(random::<32>()?);
        let id = random::<16>()?;
        let mut frames = Vec::new();
        let mut parts = Vec::new();
        for (i, data) in plain.chunks(PART).enumerate() {
            let mut header = id.to_vec();
            header.extend((i as u32).to_be_bytes());
            let ciphertext = vault::seal(key.as_ref(), &header, data)?;
            header.extend(ciphertext);
            // The signed MLS manifest binds the exact ciphertext for every
            // chunk. Other recipients knowing the file key cannot substitute it.
            parts.push(digest(&header));
            frames.push(header);
        }
        let desc = Self {
            id: bytes(&id),
            name,
            length: plain.len(),
            key: bytes(key.as_ref()),
            sha256: digest(plain),
            parts,
        };
        desc.validate(preview)?;
        Ok((desc, frames))
    }
}
impl Blob {
    fn complete(&self) -> bool {
        self.parts.iter().all(Option::is_some)
    }
    fn decode(&self) -> Result<Zeroizing<Vec<u8>>> {
        let mut result = Zeroizing::new(Vec::with_capacity(self.meta.length));
        for part in &self.parts {
            let part = part.as_deref().ok_or(Error::Waiting)?;
            result.extend_from_slice(&Zeroizing::new(decode(part, PART)?));
        }
        if result.len() != self.meta.length || digest(&result) != self.meta.sha256 {
            return Err(Error::Invalid);
        }
        Ok(result)
    }
    fn forget(&mut self) {
        self.meta.key.zeroize();
        for s in self.parts.iter_mut().flatten() {
            s.zeroize()
        }
    }
}
#[derive(Serialize, Deserialize, Clone)]
struct Reaction {
    serial: u64,
    emoji: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Message {
    pub id: String,
    pub author: String,
    pub text: String,
    pub time: u64,
    revision: u64,
    pub deleted: bool,
    edited: bool,
    reply: Option<String>,
    files: Vec<Blob>,
    reactions: BTreeMap<String, Reaction>,
    receipts: BTreeMap<String, bool>,
}
impl Message {
    pub(super) fn has_file(&self) -> bool {
        !self.files.is_empty()
    }
    pub fn forget(&mut self) {
        self.text.zeroize();
        for file in &mut self.files {
            file.forget()
        }
    }
    pub fn matches(&self, query: &str) -> bool {
        !self.deleted
            && (self.text.to_lowercase().contains(query)
                || self
                    .files
                    .iter()
                    .any(|f| f.meta.name.to_lowercase().contains(query)))
    }
    pub fn view(&self, room: &Room) -> Value {
        let file=self.files.first().map(|f|json!({"name":f.meta.name,"length":f.meta.length,"ready":f.complete(),
            "preview":self.files.get(1).is_some_and(Blob::complete),"received":f.parts.iter().flatten().count(),"total":f.parts.len()}));
        let reactions = self
            .reactions
            .iter()
            .filter_map(|(key, r)| r.emoji.as_ref().map(|e| (key, e)))
            .collect::<BTreeMap<_, _>>();
        json!({"id":self.id,"author":self.author,"time":self.time,"text":self.text,"deleted":self.deleted,"edited":self.edited,"reply":self.reply,
            "file":file,"queued":room.outbox.iter().any(|v|v.event==self.id),"reactions":reactions,"receipts":self.receipts})
    }
    fn ready(&self) -> bool {
        self.files.iter().all(Blob::complete)
    }
}
impl Room {
    fn serial(&mut self) -> Result<u64> {
        self.serial = self.serial.checked_add(1).ok_or(Error::Limit)?;
        Ok(self.serial)
    }
    fn message_mut(&mut self, id: &str) -> Result<&mut Message> {
        canonical(id, 16)?;
        self.messages
            .iter_mut()
            .find(|m| m.id == id)
            .ok_or(Error::Waiting)
    }
    fn receipt(&mut self, mls: &mut PersistentMlsClient, target: &str) -> Result<()> {
        if self.message_mut(target)?.author == identity(mls) {
            return Ok(());
        }
        let receipt = Packet::Event(Event {
            version: 1,
            id: bytes(&random::<16>()?),
            time: now(),
            serial: self.serial()?,
            kind: Kind::Receipt {
                target: target.into(),
                read: false,
            },
        });
        self.send_packet(mls, &receipt, &self.targets(&identity(mls)), "")
    }
    pub(super) fn apply(
        &mut self,
        mls: &mut PersistentMlsClient,
        author: &str,
        event: Event,
        own: bool,
    ) -> Result<()> {
        let Event {
            version,
            id,
            time,
            serial,
            kind,
        } = event;
        if version != 1 || time > 253402300799 || serial == 0 {
            return Err(Error::Invalid);
        }
        canonical(&id, 16)?;
        match kind {
            Kind::Post {
                text: body,
                reply,
                files,
            } => {
                text(&body)?;
                if (body.trim().is_empty() && files.is_empty()) || files.len() > 2 {
                    return Err(Error::Invalid);
                }
                if let Some(r) = &reply {
                    canonical(r, 16)?;
                    if r == &id {
                        return Err(Error::Invalid);
                    }
                }
                if self.messages.iter().any(|m| m.id == id) {
                    return Err(Error::Conflict);
                }
                if self.messages.len() >= 20_000 {
                    return Err(Error::Limit);
                }
                let mut blobs: Vec<Blob> = Vec::new();
                for (i, meta) in files.into_iter().enumerate() {
                    meta.validate(i == 1)?;
                    if self
                        .messages
                        .iter()
                        .any(|m| m.files.iter().any(|f| f.meta.id == meta.id))
                        || blobs.iter().any(|f| f.meta.id == meta.id)
                    {
                        return Err(Error::Conflict);
                    }
                    blobs.push(Blob {
                        parts: vec![None; meta.parts.len()],
                        meta,
                    });
                }
                let ready = blobs.is_empty();
                self.messages.push(Message {
                    id: id.clone(),
                    author: author.into(),
                    text: body,
                    time,
                    revision: serial,
                    deleted: false,
                    edited: false,
                    reply,
                    files: blobs,
                    reactions: BTreeMap::new(),
                    receipts: BTreeMap::new(),
                });
                if !own && ready {
                    self.receipt(mls, &id)?;
                }
            }
            Kind::Edit { target, text: body } => {
                text(&body)?;
                let message = self.message_mut(&target)?;
                if message.author != author {
                    return Err(Error::Denied);
                }
                if body.trim().is_empty() && message.files.is_empty() {
                    return Err(Error::Invalid);
                }
                if !message.deleted && serial > message.revision {
                    message.text.zeroize();
                    message.text = body;
                    message.revision = serial;
                    message.edited = true;
                }
            }
            Kind::Delete { target } => {
                let message = self.message_mut(&target)?;
                if message.author != author {
                    return Err(Error::Denied);
                }
                message.forget();
                message.deleted = true;
                message.edited = false;
                message.files.clear();
                message.reactions.clear();
                message.receipts.clear();
                message.reply = None;
            }
            Kind::React { target, emoji } => {
                if let Some(e) = emoji.as_ref() {
                    if e.trim().is_empty()
                        || e.chars().count() > 12
                        || e.chars().any(char::is_control)
                    {
                        return Err(Error::Invalid);
                    }
                }
                let message = self.message_mut(&target)?;
                if !message.deleted
                    && message
                        .reactions
                        .get(author)
                        .is_none_or(|r| serial > r.serial)
                {
                    message
                        .reactions
                        .insert(author.into(), Reaction { serial, emoji });
                }
            }
            Kind::Receipt { target, read } => {
                let message = self.message_mut(&target)?;
                if message.author == author {
                    return Err(Error::Denied);
                }
                if !message.deleted {
                    *message.receipts.entry(author.into()).or_default() |= read;
                }
            }
        }
        Ok(())
    }
    pub fn accept_chunk(&mut self, mls: &mut PersistentMlsClient, raw: &[u8]) -> Result<()> {
        if raw.len() < 48 || raw.len() > PART + 48 {
            return Err(Error::Invalid);
        }
        let id = bytes(&raw[..16]);
        let index =
            u32::from_be_bytes(raw[16..20].try_into().map_err(|_| Error::Invalid)?) as usize;
        let message = self
            .messages
            .iter_mut()
            .find(|m| m.files.iter().any(|f| f.meta.id == id))
            .ok_or(Error::Waiting)?;
        let file = message
            .files
            .iter_mut()
            .find(|f| f.meta.id == id)
            .ok_or(Error::Waiting)?;
        if file.meta.parts.get(index) != Some(&digest(raw)) {
            return Err(Error::Invalid);
        }
        if file.parts[index].is_some() {
            return Ok(());
        }
        let data = vault::open(
            &Zeroizing::new(canonical(&file.meta.key, 32)?),
            &raw[..20],
            &raw[20..],
        )?;
        if data.len() != (file.meta.length - index * PART).min(PART) {
            return Err(Error::Invalid);
        }
        file.parts[index] = Some(bytes(&data));
        if file.complete() {
            file.decode()?;
        }
        let target = message.id.clone();
        if message.ready() {
            self.receipt(mls, &target)?;
        }
        Ok(())
    }
}

impl Client {
    pub fn act(&mut self, room: &str, id: &str, action: Action) -> Result<()> {
        canonical(id, 16)?;
        self.edit(room, |r, mls| {
            r.ready()?;
            let me = identity(mls);
            let mut chunks = Vec::new();
            let kind = match action {
                Action::Post { text, reply, file } => {
                    if r.messages.iter().any(|m| m.id == id) {
                        return Err(Error::Conflict);
                    }
                    if let Some(target) = &reply {
                        if r.message_mut(target)?.deleted {
                            return Err(Error::Denied);
                        }
                    }
                    let mut files = Vec::new();
                    if let Some(file) = file {
                        let (data, frames) = Descriptor::build(
                            file.name,
                            &Zeroizing::new(decode(&file.data, MAX_FILE)?),
                            false,
                        )?;
                        files.push(data);
                        chunks.extend(frames);
                        if let Some(preview) = file.preview {
                            let raw = Zeroizing::new(decode(&preview, MAX_PREVIEW)?);
                            if !raw.starts_with(b"\x89PNG\r\n\x1a\n") {
                                return Err(Error::Invalid);
                            }
                            let (data, mut frames) =
                                Descriptor::build("preview.png".into(), &raw, true)?;
                            files.push(data);
                            frames.append(&mut chunks);
                            chunks = frames;
                        }
                    }
                    r.draft.zeroize();
                    r.draft_serial += 1;
                    Kind::Post { text, reply, files }
                }
                Action::Edit { target, text } => Kind::Edit { target, text },
                Action::Delete { target } => Kind::Delete { target },
                Action::React { target, emoji } => Kind::React { target, emoji },
                Action::Read { target } => {
                    let m = r.message_mut(&target)?;
                    if m.deleted || !m.ready() {
                        return Err(Error::Waiting);
                    }
                    if m.receipts.get(&me) == Some(&true) {
                        return Ok(());
                    }
                    Kind::Receipt { target, read: true }
                }
            };
            let event = Event {
                version: 1,
                id: id.into(),
                time: now(),
                serial: r.serial()?,
                kind,
            };
            let targets = r.targets(&me);
            let packet = Packet::Event(event);
            r.send_packet(mls, &packet, &targets, id)?;
            if let Packet::Event(event) = packet {
                r.apply(mls, &me, event, true)?;
            }
            for raw in chunks {
                r.accept_chunk(mls, &raw)?;
                r.enqueue(&targets, 1, &raw, id)?;
            }
            Ok(())
        })
    }
    pub fn file(&self, room: &str, id: &str, preview: bool) -> Result<Value> {
        let r = self.get(room)?;
        let m = r
            .messages
            .iter()
            .find(|m| m.id == id && !m.deleted)
            .ok_or(Error::Missing)?;
        let f = m.files.get(usize::from(preview)).ok_or(Error::Missing)?;
        let data = f.decode()?;
        if preview && !data.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(Error::Invalid);
        }
        Ok(json!({"name":f.meta.name,"data":bytes(&data)}))
    }
    pub fn draft(&mut self, room: &str, body: &str, base: u64) -> Result<u64> {
        text(body)?;
        self.edit(room, |r, _| {
            if r.removed {
                return Err(Error::Denied);
            }
            if r.draft_serial != base {
                return Err(Error::Conflict);
            }
            if r.draft != body {
                r.draft.zeroize();
                r.draft = body.into();
                r.draft_serial += 1;
            }
            Ok(r.draft_serial)
        })
    }
}
impl Client {
    /// A draft is local by default. Only an explicitly verified personal
    /// group can transport a copy. The ordinary room never receives the draft.
    pub fn share_draft(&mut self, source: &str, link: &str, consent: bool) -> Result<()> {
        if !consent || source == link {
            return Err(Error::Denied);
        }
        self.transact(|data, mls| {
            let room = data.rooms.get(source).ok_or(Error::Missing)?;
            room.ready()?;
            let packet = Packet::LinkedDraft {
                room: source.into(),
                text: room.draft.clone(),
                revision: room.draft_serial,
            };
            let personal = data.rooms.get_mut(link).ok_or(Error::Missing)?;
            if !personal.personal {
                return Err(Error::Denied);
            }
            personal.ready()?;
            personal.send_packet(mls, &packet, &personal.targets(&data.device), "")
        })
    }
}
