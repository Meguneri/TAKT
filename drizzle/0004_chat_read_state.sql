CREATE TABLE IF NOT EXISTS chat_read_state (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, chat_id)
);
--> statement-breakpoint
INSERT OR IGNORE INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
SELECT cm.user_id, cm.chat_id, COALESCE(MAX(m.id), 0), CURRENT_TIMESTAMP
FROM chat_members cm
LEFT JOIN messages m ON m.chat_id = cm.chat_id
GROUP BY cm.user_id, cm.chat_id;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);
--> statement-breakpoint
PRAGMA optimize;
