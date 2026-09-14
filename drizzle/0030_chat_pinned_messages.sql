CREATE TABLE IF NOT EXISTS chat_pinned_messages (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  pinned_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_recent
  ON chat_pinned_messages(chat_id, pinned_at DESC, message_id DESC);
--> statement-breakpoint
INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(30, '0030_chat_pinned_messages', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 30;
