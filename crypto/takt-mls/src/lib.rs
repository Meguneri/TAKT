use openmls::{
    credentials::{BasicCredential, CredentialWithKey},
    framing::{MlsMessageBodyIn, MlsMessageIn},
    group::{GroupId, MlsGroup, MlsGroupJoinConfig, StagedWelcome},
    key_packages::KeyPackage,
    prelude::{ProcessedMessageContent, SignatureScheme},
};
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::{types::Ciphersuite, OpenMlsProvider};
use std::collections::HashMap;
use tls_codec::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

// This is the exact RFC 9420 ciphersuite accepted by the server registry.
const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
const SNAPSHOT_MAGIC: &[u8; 8] = b"TAKTMLS\x01";
const MAX_SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES: usize = 16_384;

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
}
