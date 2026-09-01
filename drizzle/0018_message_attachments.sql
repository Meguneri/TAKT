CREATE TABLE IF NOT EXISTS message_attachments (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (message_id, attachment_id)
);

INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position)
SELECT id, attachment_id, 0 FROM messages WHERE attachment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment
ON message_attachments(attachment_id, message_id);

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (18, '0018_message_attachments', datetime('now'));

PRAGMA optimize;
