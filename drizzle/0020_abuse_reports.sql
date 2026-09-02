ALTER TABLE chat_invites ADD COLUMN revoked_at TEXT;
ALTER TABLE chat_invites ADD COLUMN revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE chat_invites ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS abuse_reports (
  id INTEGER PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  subject_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  message_excerpt TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'scam', 'harassment', 'other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_reports_chat_status
  ON abuse_reports(chat_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_abuse_reports_open_message
  ON abuse_reports(reporter_id, message_id)
  WHERE message_id IS NOT NULL AND status = 'open';

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (20, '0020_abuse_reports', CURRENT_TIMESTAMP);

PRAGMA optimize;
