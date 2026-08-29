ALTER TABLE attachments ADD COLUMN client_id TEXT;
ALTER TABLE messages ADD COLUMN delivered_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_uploader_client
ON attachments(uploader_id, client_id)
WHERE client_id IS NOT NULL;

PRAGMA optimize;
