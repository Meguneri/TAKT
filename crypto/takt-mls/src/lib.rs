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
use tls_codec::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

// This is the exact RFC 9420 ciphersuite accepted by the server registry.
const CIPHERSUITE: Ciphersuite =
    Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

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
        MlsMessageBodyIn::PublicMessage(value) => {
            bob_group.process_message(&bob_provider, value)
        }
        MlsMessageBodyIn::PrivateMessage(value) => {
            bob_group.process_message(&bob_provider, value)
        }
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
}
