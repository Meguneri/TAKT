use openmls::{
    credentials::{BasicCredential, CredentialWithKey},
    framing::{MlsMessageBodyIn, MlsMessageIn},
    group::{GroupId, MlsGroup, MlsGroupJoinConfig, StagedWelcome},
    key_packages::{KeyPackage, KeyPackageIn},
    prelude::{ProcessedMessageContent, ProtocolVersion, SignatureScheme},
    treesync::RatchetTreeIn,
};
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::{signatures::Signer, types::Ciphersuite, OpenMlsProvider};
use std::collections::{HashMap, VecDeque};
use tls_codec::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

mod rooms;
pub use rooms::{Authenticated, RoomState};

// This is the exact RFC 9420 ciphersuite accepted by the server registry.
const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
const SNAPSHOT_MAGIC: &[u8; 8] = b"TAKTMLS\x01";
const MAX_SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES: usize = 16_384;
const CLIENT_MAGIC: &[u8; 8] = b"TAKTCLI\x01";
const APPLICATION_MAGIC: &[u8; 8] = b"TAKTAPP\x01";
const MAX_DEVICE_CREDENTIAL_BYTES: usize = 1024;
const RELAY_PADDING_CLASSES: &[usize] = &[1024, 4096, 16_384, 65_536, 262_144, 1_048_576];
const ENVELOPE_ID_BYTES: usize = 16;
const MAX_PROCESSED_ENVELOPES: usize = 4096;
const MAX_PENDING_ENVELOPES: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddMemberMessages {
    pub commit: Vec<u8>,
    pub welcome: Vec<u8>,
    pub ratchet_tree: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayProcessResult {
    Duplicate,
    Protocol,
    Application(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PendingRelayPayload {
    Protocol,
    Application(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingRelayEnvelope {
    envelope_id: [u8; ENVELOPE_ID_BYTES],
    payload: PendingRelayPayload,
}

/// Persistent MLS client used by the signed native shell.  The provider owns
/// all secret key material.  Callers receive only protocol messages and the
/// encrypted-vault snapshot; they never receive a private signing key.
pub struct PersistentMlsClient {
    provider: OpenMlsRustCrypto,
    device_credential: Vec<u8>,
    signer_public: Vec<u8>,
    processed_envelopes: VecDeque<[u8; ENVELOPE_ID_BYTES]>,
    pending_envelopes: VecDeque<PendingRelayEnvelope>,
}

fn storage_snapshot(provider: &OpenMlsRustCrypto) -> Result<Vec<u8>, String> {
    let values = provider
        .storage()
        .values
        .read()
        .map_err(|_| "OpenMLS storage lock is poisoned".to_owned())?;
    if values.len() > MAX_SNAPSHOT_ENTRIES {
        return Err("OpenMLS storage contains too many entries".to_owned());
    }
    let mut entries = values.iter().collect::<Vec<_>>();
    entries.sort_unstable_by(|(left, _), (right, _)| left.cmp(right));
    let estimated = entries
        .iter()
        .try_fold(12usize, |total, (key, value)| {
            total
                .checked_add(8)?
                .checked_add(key.len())?
                .checked_add(value.len())
        })
        .ok_or_else(|| "OpenMLS storage snapshot is too large".to_owned())?;
    if estimated > MAX_SNAPSHOT_BYTES {
        return Err("OpenMLS storage snapshot is too large".to_owned());
    }
    let mut output = Vec::with_capacity(estimated);
    output.extend_from_slice(SNAPSHOT_MAGIC);
    output.extend_from_slice(&(entries.len() as u32).to_be_bytes());
    for (key, value) in entries {
        let key_len = u32::try_from(key.len()).map_err(|_| "OpenMLS storage key is too large")?;
        let value_len =
            u32::try_from(value.len()).map_err(|_| "OpenMLS storage value is too large")?;
        output.extend_from_slice(&key_len.to_be_bytes());
        output.extend_from_slice(&value_len.to_be_bytes());
        output.extend_from_slice(key);
        output.extend_from_slice(value);
    }
    Ok(output)
}

fn read_snapshot_u32(snapshot: &[u8], cursor: &mut usize) -> Result<usize, String> {
    let end = cursor
        .checked_add(4)
        .ok_or_else(|| "Invalid OpenMLS snapshot".to_owned())?;
    let bytes: [u8; 4] = snapshot
        .get(*cursor..end)
        .ok_or_else(|| "Truncated OpenMLS snapshot".to_owned())?
        .try_into()
        .map_err(|_| "Invalid OpenMLS snapshot".to_owned())?;
    *cursor = end;
    Ok(u32::from_be_bytes(bytes) as usize)
}

fn provider_from_snapshot(snapshot: &[u8]) -> Result<OpenMlsRustCrypto, String> {
    if snapshot.len() > MAX_SNAPSHOT_BYTES
        || snapshot.get(..SNAPSHOT_MAGIC.len()) != Some(SNAPSHOT_MAGIC)
    {
        return Err("Invalid OpenMLS snapshot header".to_owned());
    }
    let mut cursor = SNAPSHOT_MAGIC.len();
    let count = read_snapshot_u32(snapshot, &mut cursor)?;
    if count > MAX_SNAPSHOT_ENTRIES {
        return Err("OpenMLS snapshot contains too many entries".to_owned());
    }
    let mut values = HashMap::with_capacity(count);
    for _ in 0..count {
        let key_len = read_snapshot_u32(snapshot, &mut cursor)?;
        let value_len = read_snapshot_u32(snapshot, &mut cursor)?;
        let key_end = cursor
            .checked_add(key_len)
            .ok_or_else(|| "Invalid OpenMLS snapshot".to_owned())?;
        let key = snapshot
            .get(cursor..key_end)
            .ok_or_else(|| "Truncated OpenMLS snapshot".to_owned())?
            .to_vec();
        cursor = key_end;
        let value_end = cursor
            .checked_add(value_len)
            .ok_or_else(|| "Invalid OpenMLS snapshot".to_owned())?;
        let value = snapshot
            .get(cursor..value_end)
            .ok_or_else(|| "Truncated OpenMLS snapshot".to_owned())?
            .to_vec();
        cursor = value_end;
        if values.insert(key, value).is_some() {
            return Err("OpenMLS snapshot contains a duplicate key".to_owned());
        }
    }
    if cursor != snapshot.len() {
        return Err("OpenMLS snapshot contains trailing data".to_owned());
    }
    let provider = OpenMlsRustCrypto::default();
    *provider
        .storage()
        .values
        .write()
        .map_err(|_| "OpenMLS storage lock is poisoned".to_owned())? = values;
    Ok(provider)
}

fn append_sized(output: &mut Vec<u8>, value: &[u8]) -> Result<(), String> {
    let length = u32::try_from(value.len()).map_err(|_| "MLS client field is too large")?;
    output.extend_from_slice(&length.to_be_bytes());
    output.extend_from_slice(value);
    Ok(())
}

fn read_sized<'a>(snapshot: &'a [u8], cursor: &mut usize) -> Result<&'a [u8], String> {
    let length = read_snapshot_u32(snapshot, cursor)?;
    let end = cursor
        .checked_add(length)
        .ok_or_else(|| "Invalid MLS client snapshot".to_owned())?;
    let value = snapshot
        .get(*cursor..end)
        .ok_or_else(|| "Truncated MLS client snapshot".to_owned())?;
    *cursor = end;
    Ok(value)
}

impl PersistentMlsClient {
    pub fn new(device_credential: &[u8]) -> Result<Self, String> {
        if device_credential.is_empty() || device_credential.len() > MAX_DEVICE_CREDENTIAL_BYTES {
            return Err("Invalid MLS device credential".to_owned());
        }
        let provider = OpenMlsRustCrypto::default();
        let owner = identity(&provider, device_credential)?;
        Ok(Self {
            provider,
            device_credential: device_credential.to_vec(),
            signer_public: owner.signer.to_public_vec(),
            processed_envelopes: VecDeque::new(),
            pending_envelopes: VecDeque::new(),
        })
    }

    pub fn from_snapshot(snapshot: &[u8]) -> Result<Self, String> {
        if snapshot.len() > MAX_SNAPSHOT_BYTES
            || snapshot.get(..CLIENT_MAGIC.len()) != Some(CLIENT_MAGIC)
        {
            return Err("Invalid MLS client snapshot header".to_owned());
        }
        let mut cursor = CLIENT_MAGIC.len();
        let device_credential = read_sized(snapshot, &mut cursor)?.to_vec();
        let signer_public = read_sized(snapshot, &mut cursor)?.to_vec();
        let provider_bytes = read_sized(snapshot, &mut cursor)?;
        let mut processed_envelopes = VecDeque::new();
        let mut pending_envelopes = VecDeque::new();
        if cursor < snapshot.len() {
            let count = read_snapshot_u32(snapshot, &mut cursor)?;
            if count > MAX_PROCESSED_ENVELOPES {
                return Err("MLS client snapshot has too many replay markers".to_owned());
            }
            for _ in 0..count {
                let end = cursor
                    .checked_add(ENVELOPE_ID_BYTES)
                    .ok_or_else(|| "Invalid MLS client replay marker".to_owned())?;
                let marker: [u8; ENVELOPE_ID_BYTES] = snapshot
                    .get(cursor..end)
                    .ok_or_else(|| "Truncated MLS client replay marker".to_owned())?
                    .try_into()
                    .map_err(|_| "Invalid MLS client replay marker".to_owned())?;
                cursor = end;
                if processed_envelopes.contains(&marker) {
                    return Err("Duplicate MLS client replay marker".to_owned());
                }
                processed_envelopes.push_back(marker);
            }
            if cursor < snapshot.len() {
                let count = read_snapshot_u32(snapshot, &mut cursor)?;
                if count > MAX_PENDING_ENVELOPES {
                    return Err("MLS client snapshot has too many pending envelopes".to_owned());
                }
                for _ in 0..count {
                    let end = cursor
                        .checked_add(ENVELOPE_ID_BYTES)
                        .ok_or_else(|| "Invalid pending MLS envelope".to_owned())?;
                    let envelope_id: [u8; ENVELOPE_ID_BYTES] = snapshot
                        .get(cursor..end)
                        .ok_or_else(|| "Truncated pending MLS envelope".to_owned())?
                        .try_into()
                        .map_err(|_| "Invalid pending MLS envelope".to_owned())?;
                    cursor = end;
                    if processed_envelopes.contains(&envelope_id)
                        || pending_envelopes
                            .iter()
                            .any(|pending: &PendingRelayEnvelope| {
                                pending.envelope_id == envelope_id
                            })
                    {
                        return Err("Duplicate pending MLS envelope".to_owned());
                    }
                    let kind = *snapshot
                        .get(cursor)
                        .ok_or_else(|| "Truncated pending MLS envelope".to_owned())?;
                    cursor += 1;
                    let payload = match kind {
                        0 => PendingRelayPayload::Protocol,
                        1 => PendingRelayPayload::Application(
                            read_sized(snapshot, &mut cursor)?.to_vec(),
                        ),
                        _ => return Err("Invalid pending MLS envelope kind".to_owned()),
                    };
                    pending_envelopes.push_back(PendingRelayEnvelope {
                        envelope_id,
                        payload,
                    });
                }
            }
        }
        if cursor != snapshot.len()
            || device_credential.is_empty()
            || device_credential.len() > MAX_DEVICE_CREDENTIAL_BYTES
            || signer_public.is_empty()
        {
            return Err("Invalid MLS client snapshot".to_owned());
        }
        let provider = provider_from_snapshot(provider_bytes)?;
        SignatureKeyPair::read(provider.storage(), &signer_public, SignatureScheme::ED25519)
            .ok_or_else(|| "MLS signing key is missing from private state".to_owned())?;
        Ok(Self {
            provider,
            device_credential,
            signer_public,
            processed_envelopes,
            pending_envelopes,
        })
    }

    pub fn snapshot(&self) -> Result<Vec<u8>, String> {
        let provider = storage_snapshot(&self.provider)?;
        let total = CLIENT_MAGIC.len()
            + 12
            + self.device_credential.len()
            + self.signer_public.len()
            + provider.len()
            + 4
            + self.processed_envelopes.len() * ENVELOPE_ID_BYTES
            + 4
            + self
                .pending_envelopes
                .iter()
                .try_fold(0usize, |total, pending| {
                    let payload_size = match &pending.payload {
                        PendingRelayPayload::Protocol => 0,
                        PendingRelayPayload::Application(plaintext) => 4 + plaintext.len(),
                    };
                    total.checked_add(ENVELOPE_ID_BYTES + 1 + payload_size)
                })
                .ok_or_else(|| "MLS client snapshot is too large".to_owned())?;
        if total > MAX_SNAPSHOT_BYTES {
            return Err("MLS client snapshot is too large".to_owned());
        }
        let mut output = Vec::with_capacity(total);
        output.extend_from_slice(CLIENT_MAGIC);
        append_sized(&mut output, &self.device_credential)?;
        append_sized(&mut output, &self.signer_public)?;
        append_sized(&mut output, &provider)?;
        output.extend_from_slice(&(self.processed_envelopes.len() as u32).to_be_bytes());
        for envelope_id in &self.processed_envelopes {
            output.extend_from_slice(envelope_id);
        }
        output.extend_from_slice(&(self.pending_envelopes.len() as u32).to_be_bytes());
        for pending in &self.pending_envelopes {
            output.extend_from_slice(&pending.envelope_id);
            match &pending.payload {
                PendingRelayPayload::Protocol => output.push(0),
                PendingRelayPayload::Application(plaintext) => {
                    output.push(1);
                    append_sized(&mut output, plaintext)?;
                }
            }
        }
        Ok(output)
    }

    fn signer(&self) -> Result<SignatureKeyPair, String> {
        SignatureKeyPair::read(
            self.provider.storage(),
            &self.signer_public,
            SignatureScheme::ED25519,
        )
        .ok_or_else(|| "MLS signing key is missing".to_owned())
    }

    fn credential(&self) -> CredentialWithKey {
        CredentialWithKey {
            credential: BasicCredential::new(self.device_credential.clone()).into(),
            signature_key: self.signer_public.clone().into(),
        }
    }

    /// Authorize exactly one pending device, never arbitrary application data.
    pub fn sign_device_approval(
        &self,
        user_id: u64,
        approver_id: &str,
        target_id: &str,
        target_identity: &str,
        challenge: &str,
    ) -> Result<Vec<u8>, String> {
        for value in [approver_id, target_id, target_identity, challenge] {
            if value.is_empty()
                || value.len() > 200
                || !value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return Err("Invalid device approval field".to_owned());
            }
        }
        let payload = format!("takt-e2ee-approve-v1\n{user_id}\n{approver_id}\n{target_id}\n{target_identity}\n{challenge}");
        self.signer()?
            .sign(payload.as_bytes())
            .map_err(|e| format!("Device approval failed: {e:?}"))
    }

    pub fn identity_key(&self) -> &[u8] {
        &self.signer_public
    }

    pub fn credential_bytes(&self) -> Result<Vec<u8>, String> {
        self.credential()
            .credential
            .tls_serialize_detached()
            .map_err(|error| format!("serialize MLS credential: {error}"))
    }

    pub fn generate_key_packages(&mut self, count: usize) -> Result<Vec<Vec<u8>>, String> {
        if !(1..=50).contains(&count) {
            return Err("MLS KeyPackage count must be between 1 and 50".to_owned());
        }
        let signer = self.signer()?;
        (0..count)
            .map(|_| {
                KeyPackage::builder()
                    .build(CIPHERSUITE, &self.provider, &signer, self.credential())
                    .map_err(|error| format!("build MLS KeyPackage: {error}"))?
                    .key_package()
                    .tls_serialize_detached()
                    .map_err(|error| format!("serialize MLS KeyPackage: {error}"))
            })
            .collect()
    }

    pub fn create_group(&mut self, group_id: &[u8]) -> Result<(), String> {
        if group_id.len() < 16 || group_id.len() > 128 {
            return Err("Invalid MLS group id".to_owned());
        }
        let id = GroupId::from_slice(group_id);
        if MlsGroup::load(self.provider.storage(), &id)
            .map_err(|error| format!("load MLS group: {error}"))?
            .is_some()
        {
            return Ok(());
        }
        MlsGroup::builder()
            .ciphersuite(CIPHERSUITE)
            .with_group_id(id)
            .sender_ratchet_configuration(rooms::ratchets())
            .build(&self.provider, &self.signer()?, self.credential())
            .map(|_| ())
            .map_err(|error| format!("create MLS group: {error}"))
    }

    pub fn add_member(
        &mut self,
        group_id: &[u8],
        serialized_key_package: &[u8],
    ) -> Result<AddMemberMessages, String> {
        let key_package = KeyPackageIn::tls_deserialize_exact(serialized_key_package)
            .map_err(|error| format!("deserialize MLS KeyPackage: {error}"))?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|error| format!("validate MLS KeyPackage: {error}"))?;
        let id = GroupId::from_slice(group_id);
        let mut group = MlsGroup::load(self.provider.storage(), &id)
            .map_err(|error| format!("load MLS group: {error}"))?
            .ok_or_else(|| "MLS group is missing".to_owned())?;
        let (commit, welcome, _) = group
            .add_members(&self.provider, &self.signer()?, &[key_package])
            .map_err(|error| format!("add MLS member: {error}"))?;
        group
            .merge_pending_commit(&self.provider)
            .map_err(|error| format!("merge MLS add commit: {error}"))?;
        let ratchet_tree: RatchetTreeIn = group.export_ratchet_tree().into();
        let ratchet_tree = ratchet_tree
            .tls_serialize_detached()
            .map_err(|error| format!("serialize MLS ratchet tree: {error}"))?;
        Ok(AddMemberMessages {
            commit: commit
                .tls_serialize_detached()
                .map_err(|error| format!("serialize MLS commit: {error}"))?,
            welcome: welcome
                .tls_serialize_detached()
                .map_err(|error| format!("serialize MLS Welcome: {error}"))?,
            ratchet_tree,
        })
    }

    pub fn join_group(&mut self, welcome: &[u8], ratchet_tree: &[u8]) -> Result<Vec<u8>, String> {
        let incoming = MlsMessageIn::tls_deserialize_exact(welcome)
            .map_err(|error| format!("deserialize MLS Welcome: {error}"))?;
        let welcome = match incoming.extract() {
            MlsMessageBodyIn::Welcome(value) => value,
            _ => return Err("Expected an MLS Welcome".to_owned()),
        };
        let tree = RatchetTreeIn::tls_deserialize_exact(ratchet_tree)
            .map_err(|error| format!("deserialize MLS ratchet tree: {error}"))?;
        let group = StagedWelcome::new_from_welcome(
            &self.provider,
            &MlsGroupJoinConfig::builder()
                .sender_ratchet_configuration(rooms::ratchets())
                .build(),
            welcome,
            Some(tree),
        )
        .map_err(|error| format!("stage MLS Welcome: {error}"))?
        .into_group(&self.provider)
        .map_err(|error| format!("join MLS group: {error}"))?;
        Ok(group.group_id().as_slice().to_vec())
    }

    pub fn encrypt(&mut self, group_id: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let id = GroupId::from_slice(group_id);
        let mut group = MlsGroup::load(self.provider.storage(), &id)
            .map_err(|error| format!("load MLS group: {error}"))?
            .ok_or_else(|| "MLS group is missing".to_owned())?;
        group
            .create_message(&self.provider, &self.signer()?, plaintext)
            .map_err(|error| format!("encrypt MLS application message: {error}"))?
            .tls_serialize_detached()
            .map_err(|error| format!("serialize MLS application message: {error}"))
    }

    /// Produces an MLS PrivateMessage whose serialized length is exactly one
    /// relay padding class. The true application length is inside MLS
    /// encryption, so the delivery service learns only the selected class.
    pub fn encrypt_padded(
        &mut self,
        group_id: &[u8],
        plaintext: &[u8],
        padded_size: usize,
    ) -> Result<Vec<u8>, String> {
        if !RELAY_PADDING_CLASSES.contains(&padded_size) {
            return Err("Unsupported private-relay padding class".to_owned());
        }
        let original = self.snapshot()?;
        let header_size = APPLICATION_MAGIC.len() + 4;
        let minimum_plaintext = header_size
            .checked_add(plaintext.len())
            .ok_or_else(|| "MLS plaintext is too large".to_owned())?;
        let mut padded_plaintext_size = padded_size
            .checked_sub(256)
            .filter(|size| *size >= minimum_plaintext)
            .ok_or_else(|| "MLS plaintext does not fit the selected padding class".to_owned())?;
        let mut matched = false;
        for _ in 0..8 {
            let mut probe = Self::from_snapshot(&original)?;
            let probe_size = probe
                .encrypt(group_id, &vec![0; padded_plaintext_size])?
                .len();
            if probe_size == padded_size {
                matched = true;
                break;
            }
            padded_plaintext_size = if probe_size > padded_size {
                padded_plaintext_size.checked_sub(probe_size - padded_size)
            } else {
                padded_plaintext_size.checked_add(padded_size - probe_size)
            }
            .filter(|size| *size >= minimum_plaintext)
            .ok_or_else(|| "MLS plaintext does not fit the selected padding class".to_owned())?;
        }
        if !matched {
            return Err("Could not fit MLS message to the selected padding class".to_owned());
        }
        let actual_length =
            u32::try_from(plaintext.len()).map_err(|_| "MLS plaintext is too large".to_owned())?;
        let mut application = vec![0; padded_plaintext_size];
        application[..APPLICATION_MAGIC.len()].copy_from_slice(APPLICATION_MAGIC);
        application[APPLICATION_MAGIC.len()..header_size]
            .copy_from_slice(&actual_length.to_be_bytes());
        application[header_size..header_size + plaintext.len()].copy_from_slice(plaintext);

        let mut working = Self::from_snapshot(&original)?;
        let encrypted = working.encrypt(group_id, &application)?;
        if encrypted.len() != padded_size {
            return Err("MLS message did not match the selected padding class".to_owned());
        }
        *self = working;
        Ok(encrypted)
    }

    pub fn process(&mut self, group_id: &[u8], message: &[u8]) -> Result<Option<Vec<u8>>, String> {
        let id = GroupId::from_slice(group_id);
        let mut group = MlsGroup::load(self.provider.storage(), &id)
            .map_err(|error| format!("load MLS group: {error}"))?
            .ok_or_else(|| "MLS group is missing".to_owned())?;
        let incoming = MlsMessageIn::tls_deserialize_exact(message)
            .map_err(|error| format!("deserialize MLS message: {error}"))?;
        let processed = match incoming.extract() {
            MlsMessageBodyIn::PublicMessage(value) => group.process_message(&self.provider, value),
            MlsMessageBodyIn::PrivateMessage(value) => group.process_message(&self.provider, value),
            _ => return Err("Unsupported MLS message type".to_owned()),
        }
        .map_err(|error| format!("process MLS message: {error}"))?;
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(value) => Ok(Some(value.into_bytes())),
            ProcessedMessageContent::ProposalMessage(proposal)
            | ProcessedMessageContent::ExternalJoinProposalMessage(proposal) => {
                group
                    .store_pending_proposal(self.provider.storage(), *proposal)
                    .map_err(|error| format!("store MLS proposal: {error}"))?;
                Ok(None)
            }
            ProcessedMessageContent::StagedCommitMessage(commit) => {
                group
                    .merge_staged_commit(&self.provider, *commit)
                    .map_err(|error| format!("merge MLS commit: {error}"))?;
                Ok(None)
            }
            ProcessedMessageContent::OwnPendingCommit => {
                group
                    .merge_pending_commit(&self.provider)
                    .map_err(|error| format!("merge own MLS commit: {error}"))?;
                Ok(None)
            }
            ProcessedMessageContent::OwnPrivateMessage => Ok(None),
        }
    }

    pub fn process_padded(
        &mut self,
        group_id: &[u8],
        message: &[u8],
    ) -> Result<Option<Vec<u8>>, String> {
        let Some(application) = self.process(group_id, message)? else {
            return Ok(None);
        };
        let header_size = APPLICATION_MAGIC.len() + 4;
        if application.len() < header_size
            || application.get(..APPLICATION_MAGIC.len()) != Some(APPLICATION_MAGIC)
        {
            return Err("Invalid private application envelope".to_owned());
        }
        let length = u32::from_be_bytes(
            application[APPLICATION_MAGIC.len()..header_size]
                .try_into()
                .map_err(|_| "Invalid private application envelope".to_owned())?,
        ) as usize;
        let end = header_size
            .checked_add(length)
            .filter(|end| *end <= application.len())
            .ok_or_else(|| "Invalid private application length".to_owned())?;
        Ok(Some(application[header_size..end].to_vec()))
    }

    pub fn process_relay_envelope(
        &mut self,
        group_id: &[u8],
        envelope_id: &[u8],
        message: &[u8],
    ) -> Result<RelayProcessResult, String> {
        let envelope_id: [u8; ENVELOPE_ID_BYTES] = envelope_id
            .try_into()
            .map_err(|_| "Invalid private envelope id".to_owned())?;
        if self.processed_envelopes.contains(&envelope_id) {
            return Ok(RelayProcessResult::Duplicate);
        }
        if let Some(pending) = self
            .pending_envelopes
            .iter()
            .find(|pending| pending.envelope_id == envelope_id)
        {
            return Ok(match &pending.payload {
                PendingRelayPayload::Protocol => RelayProcessResult::Protocol,
                PendingRelayPayload::Application(plaintext) => {
                    RelayProcessResult::Application(plaintext.clone())
                }
            });
        }
        if self.pending_envelopes.len() == MAX_PENDING_ENVELOPES {
            return Err("Too many unacknowledged private envelopes".to_owned());
        }
        let payload = match self.process_padded(group_id, message)? {
            Some(plaintext) => PendingRelayPayload::Application(plaintext),
            None => PendingRelayPayload::Protocol,
        };
        let result = match &payload {
            PendingRelayPayload::Protocol => RelayProcessResult::Protocol,
            PendingRelayPayload::Application(plaintext) => {
                RelayProcessResult::Application(plaintext.clone())
            }
        };
        self.pending_envelopes.push_back(PendingRelayEnvelope {
            envelope_id,
            payload,
        });
        Ok(result)
    }

    pub fn acknowledge_relay_envelope(&mut self, envelope_id: &[u8]) -> Result<(), String> {
        let envelope_id: [u8; ENVELOPE_ID_BYTES] = envelope_id
            .try_into()
            .map_err(|_| "Invalid private envelope id".to_owned())?;
        if self.processed_envelopes.contains(&envelope_id) {
            return Ok(());
        }
        let Some(position) = self
            .pending_envelopes
            .iter()
            .position(|pending| pending.envelope_id == envelope_id)
        else {
            return Err("Private envelope is not pending".to_owned());
        };
        self.pending_envelopes.remove(position);
        if self.processed_envelopes.len() == MAX_PROCESSED_ENVELOPES {
            self.processed_envelopes.pop_front();
        }
        self.processed_envelopes.push_back(envelope_id);
        Ok(())
    }
}

struct Identity {
    credential: CredentialWithKey,
    signer: SignatureKeyPair,
}

fn identity(provider: &OpenMlsRustCrypto, name: &[u8]) -> Result<Identity, String> {
    let signer = SignatureKeyPair::new(SignatureScheme::ED25519)
        .map_err(|error| format!("identity signing key: {error}"))?;
    signer
        .store(provider.storage())
        .map_err(|error| format!("store identity signing key: {error}"))?;
    Ok(Identity {
        credential: CredentialWithKey {
            credential: BasicCredential::new(name.to_vec()).into(),
            signature_key: signer.public().into(),
        },
        signer,
    })
}

fn key_package(provider: &OpenMlsRustCrypto, owner: &Identity) -> Result<KeyPackage, String> {
    openmls::key_packages::KeyPackage::builder()
        .build(
            CIPHERSUITE,
            provider,
            &owner.signer,
            owner.credential.clone(),
        )
        .map(|bundle| bundle.key_package().clone())
        .map_err(|error| format!("build key package: {error}"))
}

fn two_member_roundtrip(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let alice_provider = OpenMlsRustCrypto::default();
    let bob_provider = OpenMlsRustCrypto::default();
    let alice = identity(&alice_provider, b"takt-alice-device")?;
    let bob = identity(&bob_provider, b"takt-bob-device")?;
    let bob_key_package = key_package(&bob_provider, &bob)?;

    let mut alice_group = MlsGroup::builder()
        .ciphersuite(CIPHERSUITE)
        .with_group_id(GroupId::from_slice(b"takt-mls-conformance"))
        .build(&alice_provider, &alice.signer, alice.credential.clone())
        .map_err(|error| format!("create group: {error}"))?;
    let (_commit, welcome, _group_info) = alice_group
        .add_members(&alice_provider, &alice.signer, &[bob_key_package])
        .map_err(|error| format!("add member: {error}"))?;
    alice_group
        .merge_pending_commit(&alice_provider)
        .map_err(|error| format!("merge add commit: {error}"))?;
    let ratchet_tree = alice_group.export_ratchet_tree().into();

    let serialized_welcome = welcome
        .tls_serialize_detached()
        .map_err(|error| format!("serialize Welcome: {error}"))?;
    let incoming_welcome = MlsMessageIn::tls_deserialize(&mut serialized_welcome.as_slice())
        .map_err(|error| format!("deserialize Welcome: {error}"))?;
    let welcome = match incoming_welcome.extract() {
        MlsMessageBodyIn::Welcome(value) => value,
        _ => return Err("delivery service returned a non-Welcome message".to_owned()),
    };
    let staged = StagedWelcome::new_from_welcome(
        &bob_provider,
        &MlsGroupJoinConfig::default(),
        welcome,
        Some(ratchet_tree),
    )
    .map_err(|error| format!("stage Welcome: {error}"))?;
    let mut bob_group = staged
        .into_group(&bob_provider)
        .map_err(|error| format!("join group: {error}"))?;

    let outgoing = alice_group
        .create_message(&alice_provider, &alice.signer, plaintext)
        .map_err(|error| format!("encrypt application message: {error}"))?;
    let serialized = outgoing
        .tls_serialize_detached()
        .map_err(|error| format!("serialize application message: {error}"))?;
    let incoming = MlsMessageIn::tls_deserialize(&mut serialized.as_slice())
        .map_err(|error| format!("deserialize application message: {error}"))?;
    let processed = match incoming.extract() {
        MlsMessageBodyIn::PublicMessage(value) => bob_group.process_message(&bob_provider, value),
        MlsMessageBodyIn::PrivateMessage(value) => bob_group.process_message(&bob_provider, value),
        _ => return Err("delivery service returned a non-application message".to_owned()),
    }
    .map_err(|error| format!("decrypt application message: {error}"))?;
    match processed.into_content() {
        ProcessedMessageContent::ApplicationMessage(message) => Ok(message.into_bytes()),
        _ => Err("decrypted MLS message was not application data".to_owned()),
    }
}

/// Conformance probe used before the real persistent browser store is enabled.
/// It creates two independent devices, performs an MLS Welcome flow and
/// returns the plaintext only after the second device authenticates/decrypts it.
#[wasm_bindgen]
pub fn verify_two_member_roundtrip(plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
    two_member_roundtrip(plaintext).map_err(|error| JsError::new(&error))
}

/// Parses a bounded, versioned storage snapshot before the native client puts
/// it into its encrypted vault. The snapshot itself is sensitive plaintext and
/// must never be uploaded or stored outside the native trust boundary.
#[wasm_bindgen]
pub fn validate_storage_snapshot(snapshot: &[u8]) -> Result<(), JsError> {
    provider_from_snapshot(snapshot)
        .map(|_| ())
        .map_err(|error| JsError::new(&error))
}

fn persistent_two_member_roundtrip(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let alice_provider = OpenMlsRustCrypto::default();
    let bob_provider = OpenMlsRustCrypto::default();
    let alice = identity(&alice_provider, b"takt-alice-persistent")?;
    let bob = identity(&bob_provider, b"takt-bob-persistent")?;
    let alice_public = alice.signer.to_public_vec();
    let bob_public = bob.signer.to_public_vec();
    let bob_key_package = key_package(&bob_provider, &bob)?;
    let group_id = GroupId::from_slice(b"takt-mls-persistent");

    let mut alice_group = MlsGroup::builder()
        .ciphersuite(CIPHERSUITE)
        .with_group_id(group_id.clone())
        .build(&alice_provider, &alice.signer, alice.credential)
        .map_err(|error| format!("create persistent group: {error}"))?;
    let (_commit, welcome, _group_info) = alice_group
        .add_members(&alice_provider, &alice.signer, &[bob_key_package])
        .map_err(|error| format!("add persistent member: {error}"))?;
    alice_group
        .merge_pending_commit(&alice_provider)
        .map_err(|error| format!("merge persistent add commit: {error}"))?;
    let ratchet_tree = alice_group.export_ratchet_tree().into();

    let serialized_welcome = welcome
        .tls_serialize_detached()
        .map_err(|error| format!("serialize persistent Welcome: {error}"))?;
    let incoming_welcome = MlsMessageIn::tls_deserialize(&mut serialized_welcome.as_slice())
        .map_err(|error| format!("deserialize persistent Welcome: {error}"))?;
    let welcome = match incoming_welcome.extract() {
        MlsMessageBodyIn::Welcome(value) => value,
        _ => return Err("delivery service returned a non-Welcome message".to_owned()),
    };
    StagedWelcome::new_from_welcome(
        &bob_provider,
        &MlsGroupJoinConfig::default(),
        welcome,
        Some(ratchet_tree),
    )
    .map_err(|error| format!("stage persistent Welcome: {error}"))?
    .into_group(&bob_provider)
    .map_err(|error| format!("join persistent group: {error}"))?;

    let alice_snapshot = storage_snapshot(&alice_provider)?;
    let bob_snapshot = storage_snapshot(&bob_provider)?;
    drop(alice_group);
    let alice_provider = provider_from_snapshot(&alice_snapshot)?;
    let bob_provider = provider_from_snapshot(&bob_snapshot)?;
    let alice_signer = SignatureKeyPair::read(
        alice_provider.storage(),
        &alice_public,
        SignatureScheme::ED25519,
    )
    .ok_or_else(|| "persistent Alice signing key is missing".to_owned())?;
    let _bob_signer = SignatureKeyPair::read(
        bob_provider.storage(),
        &bob_public,
        SignatureScheme::ED25519,
    )
    .ok_or_else(|| "persistent Bob signing key is missing".to_owned())?;
    let mut alice_group = MlsGroup::load(alice_provider.storage(), &group_id)
        .map_err(|error| format!("load persistent Alice group: {error}"))?
        .ok_or_else(|| "persistent Alice group is missing".to_owned())?;
    let mut bob_group = MlsGroup::load(bob_provider.storage(), &group_id)
        .map_err(|error| format!("load persistent Bob group: {error}"))?
        .ok_or_else(|| "persistent Bob group is missing".to_owned())?;

    let outgoing = alice_group
        .create_message(&alice_provider, &alice_signer, plaintext)
        .map_err(|error| format!("encrypt persistent application message: {error}"))?;
    let serialized = outgoing
        .tls_serialize_detached()
        .map_err(|error| format!("serialize persistent application message: {error}"))?;
    let incoming = MlsMessageIn::tls_deserialize(&mut serialized.as_slice())
        .map_err(|error| format!("deserialize persistent application message: {error}"))?;
    let processed = match incoming.extract() {
        MlsMessageBodyIn::PublicMessage(value) => bob_group.process_message(&bob_provider, value),
        MlsMessageBodyIn::PrivateMessage(value) => bob_group.process_message(&bob_provider, value),
        _ => return Err("delivery service returned a non-application message".to_owned()),
    }
    .map_err(|error| format!("decrypt persistent application message: {error}"))?;
    let decrypted = match processed.into_content() {
        ProcessedMessageContent::ApplicationMessage(message) => message.into_bytes(),
        _ => return Err("decrypted persistent MLS message was not application data".to_owned()),
    };

    // Processing advances and persists the secret tree. Reload once more so a
    // crash after the local transaction cannot resurrect pre-decryption keys.
    let bob_after_receive = provider_from_snapshot(&storage_snapshot(&bob_provider)?)?;
    MlsGroup::load(bob_after_receive.storage(), &group_id)
        .map_err(|error| format!("reload advanced Bob group: {error}"))?
        .ok_or_else(|| "advanced Bob group is missing".to_owned())?;
    Ok(decrypted)
}

#[wasm_bindgen]
pub fn verify_persistent_two_member_roundtrip(plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
    persistent_two_member_roundtrip(plaintext).map_err(|error| JsError::new(&error))
}

#[cfg(test)]
mod tests {
    #[test]
    fn approval_signature_is_bound_to_target_and_survives_restore() {
        use super::*;
        use openmls_traits::crypto::OpenMlsCrypto;
        let client = PersistentMlsClient::new(b"approval-device-credential").unwrap();
        let client = PersistentMlsClient::from_snapshot(&client.snapshot().unwrap()).unwrap();
        let signature = client
            .sign_device_approval(
                1,
                "trusted-device",
                "pending-device",
                "target_key",
                "challenge",
            )
            .unwrap();
        let data =
            b"takt-e2ee-approve-v1\n1\ntrusted-device\npending-device\ntarget_key\nchallenge";
        assert!(client
            .provider
            .crypto()
            .verify_signature(
                SignatureScheme::ED25519,
                data,
                client.identity_key(),
                &signature
            )
            .is_ok());
        assert!(client
            .provider
            .crypto()
            .verify_signature(
                SignatureScheme::ED25519,
                b"different target",
                client.identity_key(),
                &signature
            )
            .is_err());
        assert!(client
            .sign_device_approval(1, "trusted\ninjected", "pending", "key", "challenge")
            .is_err());
    }

    use super::*;

    #[test]
    fn encrypts_and_decrypts_between_independent_devices() {
        let plaintext = b"Takt MLS conformance message";
        assert_eq!(two_member_roundtrip(plaintext).unwrap(), plaintext);
    }

    #[test]
    fn preserves_empty_and_binary_payloads() {
        for plaintext in [b"".as_slice(), &[0, 1, 2, 127, 128, 254, 255]] {
            assert_eq!(two_member_roundtrip(plaintext).unwrap(), plaintext);
        }
    }

    #[test]
    fn persists_signers_groups_and_advanced_receive_state() {
        let plaintext = b"Takt survives a device restart";
        assert_eq!(
            persistent_two_member_roundtrip(plaintext).unwrap(),
            plaintext
        );
    }

    #[test]
    fn rejects_corrupt_storage_snapshots() {
        let provider = OpenMlsRustCrypto::default();
        let valid = storage_snapshot(&provider).unwrap();
        assert!(provider_from_snapshot(&valid).is_ok());
        for corrupt in [
            Vec::new(),
            valid[..valid.len() - 1].to_vec(),
            [valid, vec![0]].concat(),
        ] {
            assert!(provider_from_snapshot(&corrupt).is_err());
        }
    }

    #[test]
    fn persistent_client_api_keeps_keys_inside_snapshots() {
        let group_id = b"direct-chat-random-group-id";
        let mut alice = PersistentMlsClient::new(b"alice-device-random-id").unwrap();
        let mut bob = PersistentMlsClient::new(b"bob-device-random-id").unwrap();
        let bob_package = bob.generate_key_packages(1).unwrap().remove(0);
        let bob_before_welcome = bob.snapshot().unwrap();

        alice.create_group(group_id).unwrap();
        let add = alice.add_member(group_id, &bob_package).unwrap();
        let alice_snapshot = alice.snapshot().unwrap();
        let mut alice = PersistentMlsClient::from_snapshot(&alice_snapshot).unwrap();
        let mut bob = PersistentMlsClient::from_snapshot(&bob_before_welcome).unwrap();
        assert_eq!(
            bob.join_group(&add.welcome, &add.ratchet_tree).unwrap(),
            group_id
        );

        let encrypted = alice
            .encrypt(group_id, b"server must see ciphertext")
            .unwrap();
        assert!(!encrypted
            .windows(b"server must see ciphertext".len())
            .any(|window| window == b"server must see ciphertext"));
        assert_eq!(
            bob.process(group_id, &encrypted).unwrap(),
            Some(b"server must see ciphertext".to_vec())
        );

        let bob_after_receive = bob.snapshot().unwrap();
        assert!(PersistentMlsClient::from_snapshot(&bob_after_receive).is_ok());
        assert!(PersistentMlsClient::from_snapshot(&bob_after_receive[..20]).is_err());
    }

    #[test]
    fn relay_messages_hide_the_real_length_inside_fixed_classes() {
        let group_id = b"padded-direct-chat-group";
        let mut alice = PersistentMlsClient::new(b"alice-padded-device").unwrap();
        let mut bob = PersistentMlsClient::new(b"bob-padded-device-id").unwrap();
        let bob_package = bob.generate_key_packages(1).unwrap().remove(0);
        let bob_snapshot = bob.snapshot().unwrap();
        alice.create_group(group_id).unwrap();
        let add = alice.add_member(group_id, &bob_package).unwrap();
        let mut bob = PersistentMlsClient::from_snapshot(&bob_snapshot).unwrap();
        bob.join_group(&add.welcome, &add.ratchet_tree).unwrap();

        for (index, (plaintext, class)) in [
            (b"short".as_slice(), 1024usize),
            (&vec![7; 3000], 4096usize),
        ]
        .into_iter()
        .enumerate()
        {
            let ciphertext = alice.encrypt_padded(group_id, plaintext, class).unwrap();
            assert_eq!(ciphertext.len(), class);
            let envelope_id = [index as u8; ENVELOPE_ID_BYTES];
            assert_eq!(
                bob.process_relay_envelope(group_id, &envelope_id, &ciphertext)
                    .unwrap(),
                RelayProcessResult::Application(plaintext.to_vec())
            );
            let bob_snapshot = bob.snapshot().unwrap();
            bob = PersistentMlsClient::from_snapshot(&bob_snapshot).unwrap();
            assert_eq!(
                bob.process_relay_envelope(group_id, &envelope_id, &ciphertext)
                    .unwrap(),
                RelayProcessResult::Application(plaintext.to_vec())
            );
            bob.acknowledge_relay_envelope(&envelope_id).unwrap();
            let bob_snapshot = bob.snapshot().unwrap();
            bob = PersistentMlsClient::from_snapshot(&bob_snapshot).unwrap();
            assert_eq!(
                bob.process_relay_envelope(group_id, &envelope_id, &ciphertext)
                    .unwrap(),
                RelayProcessResult::Duplicate
            );
        }
        assert!(alice.encrypt_padded(group_id, b"x", 1000).is_err());
        assert!(alice
            .encrypt_padded(group_id, &vec![0; 2000], 1024)
            .is_err());
    }
}
