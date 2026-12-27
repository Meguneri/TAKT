//! One authenticated file contains the MLS snapshot, contacts, drafts,
//! encrypted-transport queue and delivery ledger. Publishing a result always
//! follows the durable write. A corrupt current revision never selects an older
//! ratchet. An archive has a different purpose, with no ability to restore keys.
use super::{bytes, random, Error, Result};
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use argon2::Argon2;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const MAX_RECORD: usize = 64 * 1024 * 1024;
const LOCAL: &[u8; 8] = b"TKPRIV\x01\0";
const ARCHIVE: &[u8; 8] = b"TKHIST\x01\0";
const HEADER: usize = 8 + 16;
type Key = Zeroizing<[u8; 32]>;

pub(super) fn seal(key: &[u8], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| Error::Invalid)?;
    let nonce = random::<12>()?;
    let mut result = nonce.to_vec();
    result.extend(
        cipher
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: plain, aad })
            .map_err(|_| Error::Storage)?,
    );
    Ok(result)
}
pub(super) fn open(key: &[u8], aad: &[u8], ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if ciphertext.len() < 28 {
        return Err(Error::Invalid);
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| Error::Invalid)?;
    cipher
        .decrypt(
            Nonce::from_slice(&ciphertext[..12]),
            Payload {
                msg: &ciphertext[12..],
                aad,
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| Error::Locked)
}
fn derive(passphrase: &str, salt: &[u8]) -> Result<Key> {
    if passphrase.trim().chars().count() < 12 || passphrase.len() > 1024 {
        return Err(Error::Passphrase);
    }
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut *key)
        .map_err(|_| Error::Storage)?;
    Ok(key)
}
fn pack(header: &[u8], context: &[u8], key: &Key, plain: &[u8]) -> Result<Vec<u8>> {
    if plain.len() > MAX_RECORD - HEADER - 28 {
        return Err(Error::Limit);
    }
    let mut encoded = header.to_vec();
    encoded.extend(seal(key.as_ref(), &[header, context].concat(), plain)?);
    Ok(encoded)
}
pub(super) fn backup(passphrase: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let salt = random::<16>()?;
    let header = [ARCHIVE.as_slice(), &salt].concat();
    pack(&header, &[], &derive(passphrase, &salt)?, plain)
}
pub(super) fn restore(passphrase: &str, encoded: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if encoded.len() < HEADER + 28 || encoded.len() > MAX_RECORD || !encoded.starts_with(ARCHIVE) {
        return Err(Error::Invalid);
    }
    let key = derive(passphrase, &encoded[8..HEADER])?;
    open(key.as_ref(), &encoded[..HEADER], &encoded[HEADER..])
}

pub(super) struct Vault {
    directory: PathBuf,
    header: Vec<u8>,
    context: [u8; 32],
    key: Key,
    _exclusive: File,
    #[cfg(test)]
    pub refuse_write: bool,
}
impl Vault {
    pub fn load(
        root: &Path,
        account: &str,
        passphrase: &str,
        create: bool,
    ) -> Result<(Self, Option<Zeroizing<Vec<u8>>>)> {
        if account.trim() != account
            || account.is_empty()
            || account.len() > 128
            || account.chars().any(char::is_control)
        {
            return Err(Error::Invalid);
        }
        let context: [u8; 32] = Sha256::digest(account.as_bytes()).into();
        let directory = root.join(bytes(&context));
        if create {
            fs::create_dir_all(&directory).map_err(|_| Error::Storage)?;
        }
        if !directory.is_dir() {
            return Err(Error::Missing);
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join("device.lock"))
            .map_err(|_| Error::Storage)?;
        lock.try_lock().map_err(|_| Error::Busy)?;
        let mut data = Vec::new();
        let path = directory.join("current.bin");
        let (header, key, plaintext) = match File::open(&path) {
            Ok(file) => {
                if create {
                    return Err(Error::Exists);
                }
                file.take((MAX_RECORD + 1) as u64)
                    .read_to_end(&mut data)
                    .map_err(|_| Error::Storage)?;
                if data.len() < HEADER + 28 || data.len() > MAX_RECORD || !data.starts_with(LOCAL) {
                    return Err(Error::Locked);
                }
                let key = derive(passphrase, &data[8..HEADER])?;
                let header = data[..HEADER].to_vec();
                let plain = open(
                    key.as_ref(),
                    &[header.as_slice(), &context].concat(),
                    &data[HEADER..],
                )?;
                (header, key, Some(plain))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && create => {
                let salt = random::<16>()?;
                (
                    [LOCAL.as_slice(), &salt].concat(),
                    derive(passphrase, &salt)?,
                    None,
                )
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Error::Missing),
            Err(_) => return Err(Error::Storage),
        };
        Ok((
            Self {
                directory,
                header,
                context,
                key,
                _exclusive: lock,
                #[cfg(test)]
                refuse_write: false,
            },
            plaintext,
        ))
    }

    pub fn write(&self, plain: &[u8]) -> Result<()> {
        let ciphertext = pack(&self.header, &self.context, &self.key, plain)?;
        let path = self.directory.join("current.bin");
        let temp = self
            .directory
            .join(format!("{}.next", bytes(&random::<16>()?)));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|_| Error::Storage)?;
        let written = file
            .write_all(&ciphertext)
            .and_then(|_| file.sync_all())
            .is_ok();
        drop(file);
        #[cfg(test)]
        let written = written && !self.refuse_write;
        if !written || fs::rename(&temp, &path).is_err() {
            let _ = fs::remove_file(&temp);
            return Err(Error::Storage);
        }
        // If the directory sync fails after rename the caller must lock and
        // reopen. It cannot safely resume from its old in-memory state.
        #[cfg(unix)]
        File::open(&self.directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| Error::Reopen)?;
        Ok(())
    }
}
