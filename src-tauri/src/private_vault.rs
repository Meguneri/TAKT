use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroize;

const VAULT_MAGIC: &[u8; 8] = b"TKVAULT\x01";
const SALT_BYTES: usize = 16;
const NONCE_BYTES: usize = 12;
const KEY_BYTES: usize = 32;
const MAX_STATE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub struct PrivateVault(Mutex<Option<VaultSession>>);

struct VaultSession {
    directory: PathBuf,
    account_hash: [u8; 32],
    key: [u8; KEY_BYTES],
}

impl Drop for VaultSession {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

#[derive(Serialize)]
pub struct StoredPrivateState {
    revision: u64,
    snapshot: String,
}

fn account_hash(account: &str) -> Result<[u8; 32], String> {
    let account = account.trim();
    if account.is_empty() || account.len() > 240 || account.chars().any(char::is_control) {
        return Err("Invalid private-vault account".to_owned());
    }
    Ok(Sha256::digest(account.as_bytes()).into())
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(DIGITS[(byte >> 4) as usize] as char);
        output.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    output
}

fn write_new_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("create private-vault file: {error}"))?;
    file.write_all(bytes)
        .map_err(|error| format!("write private-vault file: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("sync private-vault file: {error}"))
}

fn read_or_create_salt(directory: &Path) -> Result<[u8; SALT_BYTES], String> {
    let path = directory.join("salt");
    match fs::read(&path) {
        Ok(bytes) => {
            return bytes
                .try_into()
                .map_err(|_| "Invalid private-vault salt".to_owned());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("read private-vault salt: {error}")),
    }
    fs::create_dir_all(directory)
        .map_err(|error| format!("create private-vault directory: {error}"))?;
    let mut salt = [0u8; SALT_BYTES];
    getrandom::fill(&mut salt).map_err(|error| format!("generate private-vault salt: {error}"))?;
    let mut suffix = [0u8; 8];
    getrandom::fill(&mut suffix)
        .map_err(|error| format!("generate private-vault filename: {error}"))?;
    let temporary = directory.join(format!("salt-{}.next", hex(&suffix)));
    write_new_file(&temporary, &salt)?;
    match fs::rename(&temporary, &path) {
        Ok(()) => Ok(salt),
        Err(_) if path.is_file() => {
            let _ = fs::remove_file(&temporary);
            fs::read(&path)
                .map_err(|error| format!("read private-vault salt: {error}"))?
                .try_into()
                .map_err(|_| "Invalid private-vault salt".to_owned())
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(format!("install private-vault salt: {error}"))
        }
    }
}

fn derive_key(passphrase: &str, salt: &[u8]) -> Result<[u8; KEY_BYTES], String> {
    if passphrase.chars().count() < 8 || passphrase.len() > 1024 {
        return Err("Private-vault passphrase must contain 8 to 1024 bytes".to_owned());
    }
    let mut key = [0u8; KEY_BYTES];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|error| format!("derive private-vault key: {error}"))?;
    Ok(key)
}

fn state_path(directory: &Path, revision: u64) -> PathBuf {
    directory.join(format!("state-{}.bin", revision % 2))
}

fn state_aad(account_hash: &[u8; 32], header: &[u8]) -> Vec<u8> {
    let mut aad = Vec::with_capacity(account_hash.len() + header.len());
    aad.extend_from_slice(account_hash);
    aad.extend_from_slice(header);
    aad
}

fn encrypt_state(
    session: &VaultSession,
    revision: u64,
    snapshot: &[u8],
) -> Result<Vec<u8>, String> {
    if snapshot.len() > MAX_STATE_BYTES {
        return Err("Private state is too large".to_owned());
    }
    let mut nonce = [0u8; NONCE_BYTES];
    getrandom::fill(&mut nonce)
        .map_err(|error| format!("generate private-state nonce: {error}"))?;
    let mut header = Vec::with_capacity(VAULT_MAGIC.len() + 8);
    header.extend_from_slice(VAULT_MAGIC);
    header.extend_from_slice(&revision.to_be_bytes());
    let cipher = Aes256Gcm::new_from_slice(&session.key)
        .map_err(|_| "Invalid private-vault key".to_owned())?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: snapshot,
                aad: &state_aad(&session.account_hash, &header),
            },
        )
        .map_err(|_| "Encrypt private state failed".to_owned())?;
    let mut output = Vec::with_capacity(header.len() + nonce.len() + ciphertext.len());
    output.extend_from_slice(&header);
    output.extend_from_slice(&nonce);
    output.extend_from_slice(&ciphertext);
    Ok(output)
}

fn decrypt_state(session: &VaultSession, bytes: &[u8]) -> Result<(u64, Vec<u8>), String> {
    let minimum = VAULT_MAGIC.len() + 8 + NONCE_BYTES + 16;
    if bytes.len() < minimum
        || bytes.len() > MAX_STATE_BYTES + minimum
        || bytes.get(..VAULT_MAGIC.len()) != Some(VAULT_MAGIC)
    {
        return Err("Invalid private-state file".to_owned());
    }
    let revision_start = VAULT_MAGIC.len();
    let revision_end = revision_start + 8;
    let revision = u64::from_be_bytes(
        bytes[revision_start..revision_end]
            .try_into()
            .map_err(|_| "Invalid private-state revision".to_owned())?,
    );
    let nonce_end = revision_end + NONCE_BYTES;
    let cipher = Aes256Gcm::new_from_slice(&session.key)
        .map_err(|_| "Invalid private-vault key".to_owned())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&bytes[revision_end..nonce_end]),
            Payload {
                msg: &bytes[nonce_end..],
                aad: &state_aad(&session.account_hash, &bytes[..revision_end]),
            },
        )
        .map_err(|_| "Private state could not be authenticated".to_owned())?;
    Ok((revision, plaintext))
}

fn read_latest(session: &VaultSession) -> Result<Option<(u64, Vec<u8>)>, String> {
    let mut latest = None;
    let mut invalid = 0;
    for slot in 0..=1 {
        let path = session.directory.join(format!("state-{slot}.bin"));
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("open private-state file: {error}")),
        };
        let mut bytes = Vec::new();
        file.take((MAX_STATE_BYTES + 64) as u64)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("read private-state file: {error}"))?;
        match decrypt_state(session, &bytes) {
            Ok(candidate)
                if latest
                    .as_ref()
                    .is_none_or(|current: &(u64, Vec<u8>)| candidate.0 > current.0) =>
            {
                latest = Some(candidate)
            }
            Ok(_) => {}
            Err(_) => invalid += 1,
        }
    }
    if latest.is_none() && invalid > 0 {
        Err("Private state could not be unlocked".to_owned())
    } else {
        Ok(latest)
    }
}

fn store_next(session: &VaultSession, snapshot: &[u8]) -> Result<u64, String> {
    let revision = match read_latest(session)? {
        Some(current) => current
            .0
            .checked_add(1)
            .ok_or_else(|| "Private-state revision exhausted".to_owned())?,
        None => 1,
    };
    let encrypted = encrypt_state(session, revision, snapshot)?;
    let target = state_path(&session.directory, revision);
    let mut suffix = [0u8; 8];
    getrandom::fill(&mut suffix)
        .map_err(|error| format!("generate private-state filename: {error}"))?;
    let temporary = session
        .directory
        .join(format!("state-{}.next", hex(&suffix)));
    write_new_file(&temporary, &encrypted)?;
    if target.exists() {
        fs::remove_file(&target).map_err(|error| format!("rotate private-state slot: {error}"))?;
    }
    fs::rename(&temporary, &target)
        .map_err(|error| format!("install private-state slot: {error}"))?;
    if let Ok(directory) = File::open(&session.directory) {
        let _ = directory.sync_all();
    }
    Ok(revision)
}

fn vault_directory(app: &AppHandle, account: &str) -> Result<(PathBuf, [u8; 32]), String> {
    let hash = account_hash(account)?;
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("private-vault");
    Ok((root.join(hex(&hash)), hash))
}

#[tauri::command]
pub fn unlock_private_vault(
    app: AppHandle,
    vault: State<'_, PrivateVault>,
    account: String,
    passphrase: String,
) -> Result<bool, String> {
    let (directory, account_hash) = vault_directory(&app, &account)?;
    let salt = read_or_create_salt(&directory)?;
    let session = VaultSession {
        directory,
        account_hash,
        key: derive_key(&passphrase, &salt)?,
    };
    let exists = read_latest(&session)?.is_some();
    *vault
        .0
        .lock()
        .map_err(|_| "Private-vault lock is poisoned".to_owned())? = Some(session);
    Ok(exists)
}

#[tauri::command]
pub fn read_private_state(
    vault: State<'_, PrivateVault>,
) -> Result<Option<StoredPrivateState>, String> {
    let guard = vault
        .0
        .lock()
        .map_err(|_| "Private-vault lock is poisoned".to_owned())?;
    let session = guard
        .as_ref()
        .ok_or_else(|| "Private vault is locked".to_owned())?;
    read_latest(session).map(|state| {
        state.map(|(revision, snapshot)| StoredPrivateState {
            revision,
            snapshot: URL_SAFE_NO_PAD.encode(snapshot),
        })
    })
}

#[tauri::command]
pub fn write_private_state(
    vault: State<'_, PrivateVault>,
    snapshot: String,
) -> Result<u64, String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(snapshot.as_bytes())
        .map_err(|_| "Invalid private-state encoding".to_owned())?;
    let guard = vault
        .0
        .lock()
        .map_err(|_| "Private-vault lock is poisoned".to_owned())?;
    let session = guard
        .as_ref()
        .ok_or_else(|| "Private vault is locked".to_owned())?;
    store_next(session, &bytes)
}

#[tauri::command]
pub fn lock_private_vault(vault: State<'_, PrivateVault>) -> Result<(), String> {
    *vault
        .0
        .lock()
        .map_err(|_| "Private-vault lock is poisoned".to_owned())? = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(directory: PathBuf, key_byte: u8) -> VaultSession {
        VaultSession {
            directory,
            account_hash: [9; 32],
            key: [key_byte; KEY_BYTES],
        }
    }

    fn temporary_directory() -> PathBuf {
        let mut random = [0u8; 8];
        getrandom::fill(&mut random).unwrap();
        let path = std::env::temp_dir().join(format!("takt-private-vault-test-{}", hex(&random)));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn two_slots_keep_the_latest_authenticated_state() {
        let directory = temporary_directory();
        let vault = session(directory.clone(), 7);
        assert_eq!(store_next(&vault, b"first").unwrap(), 1);
        assert_eq!(store_next(&vault, b"second").unwrap(), 2);
        assert_eq!(store_next(&vault, b"third").unwrap(), 3);
        assert_eq!(read_latest(&vault).unwrap(), Some((3, b"third".to_vec())));
        fs::remove_file(state_path(&directory, 3)).unwrap();
        assert_eq!(read_latest(&vault).unwrap(), Some((2, b"second".to_vec())));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn wrong_key_and_tampering_never_return_plaintext() {
        let directory = temporary_directory();
        let vault = session(directory.clone(), 3);
        store_next(&vault, b"private message state").unwrap();
        assert!(read_latest(&session(directory.clone(), 4)).is_err());
        let path = state_path(&directory, 1);
        let mut bytes = fs::read(&path).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(&path, bytes).unwrap();
        assert!(read_latest(&vault).is_err());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn account_paths_do_not_contain_account_names() {
        let hash = account_hash("user@example.test").unwrap();
        assert_eq!(hex(&hash).len(), 64);
        assert!(!hex(&hash).contains("user"));
        assert!(account_hash("\n").is_err());
    }
}
