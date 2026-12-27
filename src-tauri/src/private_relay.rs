use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{blocking::Client, redirect::Policy, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

const RELAY_ORIGIN: &str = "https://takt-private-relay.meguneri.chatgpt.site/";
const TOKEN_BYTES: usize = 32;
const ENVELOPE_ID_BYTES: usize = 16;
const MAX_RESPONSE_BYTES: u64 = 1_500_000;
const POW_BITS: usize = 18;
const PADDING_CLASSES: &[usize] = &[1024, 4096, 16_384, 65_536, 262_144, 1_048_576];

#[derive(Clone)]
pub struct PrivateRelay {
    origin: Url,
    client: Client,
}

#[derive(Serialize)]
pub struct PrivateMailbox {
    mailbox_id: String,
    read_capability: String,
    write_capability: String,
    expires_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct PrivateEnvelope {
    sequence: u64,
    envelope_id: String,
    ciphertext: String,
    padded_size: usize,
}

#[derive(Serialize)]
pub struct PrivateEnvelopePage {
    envelopes: Vec<PrivateEnvelope>,
    cursor: u64,
}

#[derive(Serialize)]
struct MailboxRegistration<'a> {
    mailbox_id: &'a str,
    read_capability_hash: String,
    write_capability_hash: String,
    proof_timestamp: u64,
    proof_nonce: String,
}

#[derive(Deserialize)]
struct MailboxCreated {
    mailbox_id: String,
    expires_at: String,
}

#[derive(Serialize)]
struct EnvelopeUpload<'a> {
    envelope_id: &'a str,
    ciphertext: &'a str,
    padded_size: usize,
}

#[derive(Deserialize)]
struct EnvelopePageResponse {
    envelopes: Vec<PrivateEnvelope>,
    cursor: u64,
}

impl PrivateRelay {
    pub fn new() -> Result<Self, String> {
        let origin = Url::parse(RELAY_ORIGIN).map_err(|_| "Invalid private relay URL")?;
        if origin.scheme() != "https"
            || origin.host_str().is_none()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err("Private relay must use a fixed HTTPS origin".to_owned());
        }
        let client = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .map_err(|error| format!("initialize private relay: {error}"))?;
        Ok(Self { origin, client })
    }

    fn url(&self, path: &str) -> Result<Url, String> {
        if !path.starts_with("/v1/mailboxes/") && path != "/v1/mailboxes" {
            return Err("Invalid private relay path".to_owned());
        }
        self.origin
            .join(path.trim_start_matches('/'))
            .map_err(|_| "Invalid private relay path".to_owned())
    }

    fn json<T: for<'de> Deserialize<'de>>(
        &self,
        response: reqwest::blocking::Response,
    ) -> Result<T, String> {
        if !response.status().is_success() {
            return Err(format!(
                "Private relay rejected the request ({})",
                response.status()
            ));
        }
        let mut bytes = Vec::new();
        response
            .take(MAX_RESPONSE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read private relay response".to_owned())?;
        if bytes.len() as u64 > MAX_RESPONSE_BYTES {
            return Err("Private relay response is too large".to_owned());
        }
        serde_json::from_slice(&bytes).map_err(|_| "Invalid private relay response".to_owned())
    }

    fn create_mailbox(&self) -> Result<PrivateMailbox, String> {
        let mailbox_id = random_token(TOKEN_BYTES)?;
        let read_capability = random_token(TOKEN_BYTES)?;
        let write_capability = random_token(TOKEN_BYTES)?;
        let proof_timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "System clock is invalid".to_owned())?
            .as_secs();
        let prefix = format!("{mailbox_id}.{proof_timestamp}.");
        let proof_nonce = (0u64..10_000_000)
            .map(|nonce| nonce.to_string())
            .find(|nonce| {
                leading_zero_bits(&Sha256::digest(format!("{prefix}{nonce}").as_bytes()))
                    >= POW_BITS
            })
            .ok_or_else(|| "Could not create private mailbox proof".to_owned())?;
        let request = MailboxRegistration {
            mailbox_id: &mailbox_id,
            read_capability_hash: hash_capability(&read_capability),
            write_capability_hash: hash_capability(&write_capability),
            proof_timestamp,
            proof_nonce,
        };
        let response = self
            .client
            .post(self.url("/v1/mailboxes")?)
            .json(&request)
            .send()
            .map_err(|_| "Private relay is unavailable".to_owned())?;
        let created: MailboxCreated = self.json(response)?;
        if created.mailbox_id != mailbox_id {
            return Err("Private relay returned the wrong mailbox".to_owned());
        }
        Ok(PrivateMailbox {
            mailbox_id,
            read_capability,
            write_capability,
            expires_at: created.expires_at,
        })
    }

    fn put(
        &self,
        mailbox_id: &str,
        write_capability: &str,
        envelope_id: &str,
        ciphertext: &str,
        padded_size: usize,
    ) -> Result<String, String> {
        validate_token(mailbox_id, TOKEN_BYTES, "mailbox")?;
        validate_token(write_capability, TOKEN_BYTES, "write capability")?;
        if !PADDING_CLASSES.contains(&padded_size) {
            return Err("Invalid private envelope size".to_owned());
        }
        let bytes = decode_exact(ciphertext, padded_size, "private envelope")?;
        if bytes.len() != padded_size {
            return Err("Invalid private envelope size".to_owned());
        }
        validate_token(envelope_id, ENVELOPE_ID_BYTES, "envelope")?;
        let response = self
            .client
            .post(self.url(&format!("/v1/mailboxes/{mailbox_id}/envelopes"))?)
            .bearer_auth(write_capability)
            .json(&EnvelopeUpload {
                envelope_id,
                ciphertext,
                padded_size,
            })
            .send()
            .map_err(|_| "Private relay is unavailable".to_owned())?;
        #[derive(Deserialize)]
        struct Receipt {
            envelope_id: String,
        }
        let receipt: Receipt = self.json(response)?;
        if receipt.envelope_id != envelope_id {
            return Err("Private relay acknowledgement mismatch".to_owned());
        }
        Ok(receipt.envelope_id)
    }

    fn get(
        &self,
        mailbox_id: &str,
        read_capability: &str,
        after: u64,
    ) -> Result<PrivateEnvelopePage, String> {
        validate_token(mailbox_id, TOKEN_BYTES, "mailbox")?;
        validate_token(read_capability, TOKEN_BYTES, "read capability")?;
        let mut url = self.url(&format!("/v1/mailboxes/{mailbox_id}/envelopes"))?;
        url.query_pairs_mut()
            .append_pair("after", &after.to_string())
            .append_pair("limit", "50");
        let response = self
            .client
            .get(url)
            .bearer_auth(read_capability)
            .send()
            .map_err(|_| "Private relay is unavailable".to_owned())?;
        let page: EnvelopePageResponse = self.json(response)?;
        let mut previous = after;
        if page.envelopes.len() > 50
            || page.envelopes.iter().any(|e| {
                let old = previous;
                previous = e.sequence;
                e.sequence <= old || e.sequence > 9_007_199_254_740_991
            })
            || page.cursor != previous
            || page.envelopes.iter().any(|envelope| {
                !PADDING_CLASSES.contains(&envelope.padded_size)
                    || validate_token(&envelope.envelope_id, ENVELOPE_ID_BYTES, "envelope").is_err()
                    || decode_exact(
                        &envelope.ciphertext,
                        envelope.padded_size,
                        "private envelope",
                    )
                    .map(|v| v.len() != envelope.padded_size)
                    .unwrap_or(true)
            })
        {
            return Err("Invalid private relay envelope page".to_owned());
        }
        Ok(PrivateEnvelopePage {
            envelopes: page.envelopes,
            cursor: page.cursor,
        })
    }

    fn delete(
        &self,
        mailbox_id: &str,
        read_capability: &str,
        envelope_id: &str,
    ) -> Result<(), String> {
        validate_token(mailbox_id, TOKEN_BYTES, "mailbox")?;
        validate_token(read_capability, TOKEN_BYTES, "read capability")?;
        validate_token(envelope_id, ENVELOPE_ID_BYTES, "envelope")?;
        let response = self
            .client
            .delete(self.url(&format!(
                "/v1/mailboxes/{mailbox_id}/envelopes/{envelope_id}"
            ))?)
            .bearer_auth(read_capability)
            .send()
            .map_err(|_| "Private relay is unavailable".to_owned())?;
        if response.status().as_u16() != 204 {
            return Err(format!(
                "Private relay rejected the request ({})",
                response.status()
            ));
        }
        Ok(())
    }
}

fn random_token(bytes: usize) -> Result<String, String> {
    let mut value = vec![0; bytes];
    getrandom::fill(&mut value)
        .map_err(|error| format!("generate private relay token: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(value))
}

fn hash_capability(value: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(value.as_bytes()))
}

fn decode_exact(value: &str, maximum: usize, label: &str) -> Result<Vec<u8>, String> {
    if value.len() > maximum.saturating_mul(4).saturating_add(2) / 3 + 4 {
        return Err(format!("{label} is too large"));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(value.as_bytes())
        .map_err(|_| format!("Invalid {label}"))?;
    if URL_SAFE_NO_PAD.encode(&bytes) != value || bytes.len() > maximum {
        return Err(format!("Invalid {label}"));
    }
    Ok(bytes)
}

fn validate_token(value: &str, bytes: usize, label: &str) -> Result<(), String> {
    if decode_exact(value, bytes, label)?.len() != bytes {
        return Err(format!("Invalid {label}"));
    }
    Ok(())
}

fn leading_zero_bits(bytes: &[u8]) -> usize {
    let mut count = 0;
    for byte in bytes {
        if *byte == 0 {
            count += 8;
        } else {
            count += byte.leading_zeros() as usize;
            break;
        }
    }
    count
}

#[tauri::command]
pub async fn private_relay_create_mailbox(
    relay: State<'_, PrivateRelay>,
) -> Result<PrivateMailbox, String> {
    let relay = relay.inner().clone();
    tauri::async_runtime::spawn_blocking(move || relay.create_mailbox())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn private_relay_put(
    relay: State<'_, PrivateRelay>,
    mailbox_id: String,
    write_capability: String,
    envelope_id: Option<String>,
    ciphertext: String,
    padded_size: usize,
) -> Result<String, String> {
    let relay = relay.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let id = match envelope_id {
            Some(id) => id,
            None => random_token(ENVELOPE_ID_BYTES)?,
        };
        relay.put(
            &mailbox_id,
            &write_capability,
            &id,
            &ciphertext,
            padded_size,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn private_relay_get(
    relay: State<'_, PrivateRelay>,
    mailbox_id: String,
    read_capability: String,
    after: u64,
) -> Result<PrivateEnvelopePage, String> {
    let relay = relay.inner().clone();
    tauri::async_runtime::spawn_blocking(move || relay.get(&mailbox_id, &read_capability, after))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn private_relay_delete(
    relay: State<'_, PrivateRelay>,
    mailbox_id: String,
    read_capability: String,
    envelope_id: String,
) -> Result<(), String> {
    let relay = relay.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        relay.delete(&mailbox_id, &read_capability, &envelope_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(feature = "private-review")]
impl takt_private::Relay for PrivateRelay {
    fn register(&self) -> takt_private::Result<takt_private::Mailbox> {
        let m = self
            .create_mailbox()
            .map_err(|_| takt_private::Error::Offline)?;
        Ok(takt_private::Mailbox {
            id: m.mailbox_id,
            read: m.read_capability,
            write: m.write_capability,
        })
    }
    fn upload(
        &self,
        mailbox: &str,
        write: &str,
        frame: &takt_private::Envelope,
    ) -> takt_private::Result<()> {
        self.put(mailbox, write, &frame.id, &frame.ciphertext, frame.size)
            .map(|_| ())
            .map_err(|_| takt_private::Error::Offline)
    }
    fn page(
        &self,
        mailbox: &str,
        read: &str,
        after: u64,
    ) -> takt_private::Result<Vec<(u64, takt_private::Envelope)>> {
        let page = self
            .get(mailbox, read, after)
            .map_err(|_| takt_private::Error::Offline)?;
        Ok(page
            .envelopes
            .into_iter()
            .map(|e| {
                (
                    e.sequence,
                    takt_private::Envelope {
                        id: e.envelope_id,
                        ciphertext: e.ciphertext,
                        size: e.padded_size,
                    },
                )
            })
            .collect())
    }
    fn erase(&self, mailbox: &str, read: &str, envelope: &str) -> takt_private::Result<()> {
        self.delete(mailbox, read, envelope)
            .map_err(|_| takt_private::Error::Offline)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_origin_and_tokens_are_fixed_and_canonical() {
        let relay = PrivateRelay::new().unwrap();
        assert_eq!(relay.origin.as_str(), RELAY_ORIGIN);
        let token = URL_SAFE_NO_PAD.encode([7u8; TOKEN_BYTES]);
        assert!(validate_token(&token, TOKEN_BYTES, "token").is_ok());
        assert!(validate_token(&(token + "="), TOKEN_BYTES, "token").is_err());
        assert!(relay.url("https://attacker.invalid/").is_err());
        assert!(relay.url("/api/messages").is_err());
    }

    #[test]
    fn proof_and_padding_helpers_are_bounded() {
        assert_eq!(leading_zero_bits(&[0, 0, 0x10]), 19);
        assert!(decode_exact(&URL_SAFE_NO_PAD.encode([1u8; 1024]), 1024, "envelope").is_ok());
        assert!(decode_exact(&URL_SAFE_NO_PAD.encode([1u8; 1025]), 1024, "envelope").is_err());
    }
}
