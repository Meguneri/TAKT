-- One aggregate row, including existing queues on upgrade. The per-mailbox
-- budget is derived from the queue itself. No client activity history.
CREATE TABLE IF NOT EXISTS private_capacity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mailboxes INTEGER NOT NULL CHECK (mailboxes >= 0),
    envelopes INTEGER NOT NULL CHECK (envelopes >= 0),
    padded_bytes INTEGER NOT NULL CHECK (padded_bytes >= 0)
);

INSERT OR IGNORE INTO private_capacity(id, mailboxes, envelopes, padded_bytes)
SELECT 1, (SELECT COUNT(*) FROM private_mailboxes), COUNT(*), COALESCE(SUM(padded_size), 0)
FROM private_envelopes;

CREATE TRIGGER IF NOT EXISTS relay_add_mailbox AFTER INSERT ON private_mailboxes
BEGIN
    UPDATE private_capacity SET mailboxes = mailboxes + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS relay_remove_mailbox AFTER DELETE ON private_mailboxes
BEGIN
    UPDATE private_capacity SET mailboxes = mailboxes - 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS relay_add_envelope AFTER INSERT ON private_envelopes
BEGIN
    UPDATE private_capacity SET envelopes = envelopes + 1, padded_bytes = padded_bytes + NEW.padded_size WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS relay_remove_envelope AFTER DELETE ON private_envelopes
BEGIN
    UPDATE private_capacity SET envelopes = envelopes - 1, padded_bytes = padded_bytes - OLD.padded_size WHERE id = 1;
END;

CREATE INDEX IF NOT EXISTS idx_private_mailboxes_expiry ON private_mailboxes(expires_at);
CREATE INDEX IF NOT EXISTS idx_private_envelopes_page ON private_envelopes(mailbox_id, sequence, expires_at, padded_size);

PRAGMA user_version = 2;
