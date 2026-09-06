use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Serialize;
use std::sync::Mutex;
use takt_mls::{AddMemberMessages, PersistentMlsClient, RelayProcessResult};
use tauri::State;

use crate::private_vault::PrivateVault;

const MAX_GROUP_ID_BYTES: usize = 128;
const MAX_KEY_PACKAGE_BYTES: usize = 65_536;
const MAX_MLS_MESSAGE_BYTES: usize = 1_048_576;
const MAX_PLAINTEXT_BYTES: usize = 1_000_000;

#[derive(Default)]
pub struct PrivateMls(Mutex<Option<PersistentMlsClient>>);

impl PrivateMls {
    pub(crate) fn clear(&self) -> Result<(), String> {
        *self
            .0
            .lock()
            .map_err(|_| "Private MLS lock is poisoned".to_owned())? = None;
        Ok(())
    }

    fn with_client<T>(
        &self,
        operation: impl FnOnce(&PersistentMlsClient) -> Result<T, String>,
    ) -> Result<T, String> {
        let guard = self
            .0
            .lock()
            .map_err(|_| "Private MLS lock is poisoned".to_owned())?;
        operation(
            guard
                .as_ref()
                .ok_or_else(|| "Private MLS is locked".to_owned())?,
        )
    }

    fn mutate<T>(
        &self,
        vault: &PrivateVault,
        operation: impl FnOnce(&mut PersistentMlsClient) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self
            .0
            .lock()
            .map_err(|_| "Private MLS lock is poisoned".to_owned())?;
        let client = guard
            .as_mut()
            .ok_or_else(|| "Private MLS is locked".to_owned())?;
        let before = client.snapshot()?;
        let result = match operation(client) {
            Ok(value) => value,
            Err(error) => {
                *client = PersistentMlsClient::from_snapshot(&before)?;
                return Err(error);
            }
        };
        let after = match client.snapshot() {
            Ok(snapshot) => snapshot,
            Err(error) => {
                *client = PersistentMlsClient::from_snapshot(&before)?;
                return Err(error);
            }
        };
        if let Err(error) = vault.write_snapshot(&after) {
            *client = PersistentMlsClient::from_snapshot(&before)?;
            return Err(error);
        }
        Ok(result)
    }
}

#[derive(Serialize)]
pub struct PrivateMlsIdentity {
    protocol: &'static str,
    cipher_suite: &'static str,
    identity_key: String,
    credential: String,
}

#[derive(Serialize)]
pub struct PrivateMlsPublicBundle {
    identity: PrivateMlsIdentity,
    key_packages: Vec<String>,
}

#[derive(Serialize)]
pub struct PrivateMlsAddMember {
    commit: String,
    welcome: String,
    ratchet_tree: String,
}

#[derive(Serialize)]
pub struct PrivateMlsProcessed {
    kind: &'static str,
    plaintext: Option<String>,
}

fn encode(value: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(value)
}

fn decode(value: &str, maximum: usize, label: &str) -> Result<Vec<u8>, String> {
    if value.len() > maximum.saturating_mul(4).saturating_add(2) / 3 + 4 {
        return Err(format!("{label} is too large"));
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(value.as_bytes())
        .map_err(|_| format!("Invalid {label} encoding"))?;
    if decoded.len() > maximum {
        return Err(format!("{label} is too large"));
    }
    Ok(decoded)
}

fn identity(client: &PersistentMlsClient) -> Result<PrivateMlsIdentity, String> {
    Ok(PrivateMlsIdentity {
        protocol: "MLS 1.0",
        cipher_suite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        identity_key: encode(client.identity_key()),
        credential: encode(&client.credential_bytes()?),
    })
}

#[tauri::command]
pub fn initialize_private_mls(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    device_credential: String,
) -> Result<PrivateMlsIdentity, String> {
    let device_credential = decode(
        &device_credential,
        MAX_GROUP_ID_BYTES,
        "MLS device credential",
    )?;
    if device_credential.len() < 16 {
        return Err("MLS device credential is too short".to_owned());
    }
    let stored = vault.read_snapshot()?;
    let was_new = stored.is_none();
    let client = match stored {
        Some(snapshot) => PersistentMlsClient::from_snapshot(&snapshot)?,
        None => PersistentMlsClient::new(&device_credential)?,
    };
    let public = identity(&client)?;
    let snapshot = client.snapshot()?;
    {
        let mut guard = mls
            .0
            .lock()
            .map_err(|_| "Private MLS lock is poisoned".to_owned())?;
        if was_new {
            vault.write_snapshot(&snapshot)?;
        }
        *guard = Some(client);
    }
    Ok(public)
}

#[tauri::command]
pub fn private_mls_public_bundle(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    count: usize,
) -> Result<PrivateMlsPublicBundle, String> {
    mls.mutate(&vault, |client| {
        Ok(PrivateMlsPublicBundle {
            identity: identity(client)?,
            key_packages: client
                .generate_key_packages(count)?
                .into_iter()
                .map(|package| encode(&package))
                .collect(),
        })
    })
}

#[tauri::command]
pub fn private_mls_create_group(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    group_id: String,
) -> Result<(), String> {
    let group_id = decode(&group_id, MAX_GROUP_ID_BYTES, "MLS group id")?;
    mls.mutate(&vault, |client| client.create_group(&group_id))
}

#[tauri::command]
pub fn private_mls_add_member(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    group_id: String,
    key_package: String,
) -> Result<PrivateMlsAddMember, String> {
    let group_id = decode(&group_id, MAX_GROUP_ID_BYTES, "MLS group id")?;
    let key_package = decode(&key_package, MAX_KEY_PACKAGE_BYTES, "MLS KeyPackage")?;
    mls.mutate(&vault, |client| {
        let AddMemberMessages {
            commit,
            welcome,
            ratchet_tree,
        } = client.add_member(&group_id, &key_package)?;
        Ok(PrivateMlsAddMember {
            commit: encode(&commit),
            welcome: encode(&welcome),
            ratchet_tree: encode(&ratchet_tree),
        })
    })
}

#[tauri::command]
pub fn private_mls_join_group(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    welcome: String,
    ratchet_tree: String,
) -> Result<String, String> {
    let welcome = decode(&welcome, MAX_MLS_MESSAGE_BYTES, "MLS Welcome")?;
    let ratchet_tree = decode(&ratchet_tree, MAX_MLS_MESSAGE_BYTES, "MLS ratchet tree")?;
    mls.mutate(&vault, |client| {
        client
            .join_group(&welcome, &ratchet_tree)
            .map(|group_id| encode(&group_id))
    })
}

#[tauri::command]
pub fn private_mls_encrypt(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    group_id: String,
    plaintext: String,
    padded_size: usize,
) -> Result<String, String> {
    let group_id = decode(&group_id, MAX_GROUP_ID_BYTES, "MLS group id")?;
    let plaintext = decode(&plaintext, MAX_PLAINTEXT_BYTES, "MLS plaintext")?;
    mls.mutate(&vault, |client| {
        client
            .encrypt_padded(&group_id, &plaintext, padded_size)
            .map(|ciphertext| encode(&ciphertext))
    })
}

#[tauri::command]
pub fn private_mls_process(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    group_id: String,
    envelope_id: String,
    message: String,
) -> Result<PrivateMlsProcessed, String> {
    let group_id = decode(&group_id, MAX_GROUP_ID_BYTES, "MLS group id")?;
    let envelope_id = decode(&envelope_id, 16, "private envelope id")?;
    let message = decode(&message, MAX_MLS_MESSAGE_BYTES, "MLS message")?;
    mls.mutate(&vault, |client| {
        client
            .process_relay_envelope(&group_id, &envelope_id, &message)
            .map(|result| match result {
                RelayProcessResult::Application(plaintext) => PrivateMlsProcessed {
                    kind: "application",
                    plaintext: Some(encode(&plaintext)),
                },
                RelayProcessResult::Protocol => PrivateMlsProcessed {
                    kind: "protocol",
                    plaintext: None,
                },
                RelayProcessResult::Duplicate => PrivateMlsProcessed {
                    kind: "duplicate",
                    plaintext: None,
                },
            })
    })
}

#[tauri::command]
pub fn private_mls_acknowledge(
    vault: State<'_, PrivateVault>,
    mls: State<'_, PrivateMls>,
    envelope_id: String,
) -> Result<(), String> {
    let envelope_id = decode(&envelope_id, 16, "private envelope id")?;
    mls.mutate(&vault, |client| {
        client.acknowledge_relay_envelope(&envelope_id)
    })
}

#[tauri::command]
pub fn private_mls_identity(mls: State<'_, PrivateMls>) -> Result<PrivateMlsIdentity, String> {
    mls.with_client(identity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_decoder_rejects_invalid_and_oversized_input_before_crypto() {
        assert!(decode("!", 32, "test").is_err());
        assert!(decode(&"A".repeat(1000), 32, "test").is_err());
        assert_eq!(decode(&encode(b"private"), 32, "test").unwrap(), b"private");
    }
}
