#[path = "private_transport.rs"]
mod transport;
use tauri::State;
use transport::{random_token, ENVELOPE_ID_BYTES};
pub use transport::{PrivateEnvelopePage, PrivateMailbox, PrivateRelay};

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
        relay
            .put(
                &mailbox_id,
                &write_capability,
                &id,
                &ciphertext,
                padded_size,
            )
            .map_err(transport::MailboxIssue::message)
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
    tauri::async_runtime::spawn_blocking(move || {
        relay
            .get(&mailbox_id, &read_capability, after)
            .map_err(transport::MailboxIssue::message)
    })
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
