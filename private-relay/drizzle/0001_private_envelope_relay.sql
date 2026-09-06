CREATE TABLE IF NOT EXISTS private_mailboxes (
    mailbox_id TEXT PRIMARY KEY,
    read_capability_hash TEXT NOT NULL,
    write_capability_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS private_envelopes (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    envelope_id TEXT NOT NULL,
    mailbox_id TEXT NOT NULL REFERENCES private_mailboxes(mailbox_id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    padded_size INTEGER NOT NULL CHECK (padded_size IN (1024, 4096, 16384, 65536, 262144, 1048576)),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    UNIQUE (mailbox_id, envelope_id)
);

CREATE INDEX IF NOT EXISTS idx_private_envelopes_mailbox_sequence
ON private_envelopes(mailbox_id, sequence);

CREATE INDEX IF NOT EXISTS idx_private_envelopes_expiry
ON private_envelopes(expires_at);

PRAGMA user_version = 1;
PRAGMA optimize;
