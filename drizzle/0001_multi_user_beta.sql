ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN platform_user_id TEXT;
ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN last_seen TEXT;
ALTER TABLE chat_members ADD COLUMN joined_at TEXT;

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  uploader_id INTEGER NOT NULL REFERENCES users(id),
  storage_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'voice')),
  created_at TEXT NOT NULL
);

ALTER TABLE messages ADD COLUMN attachment_id INTEGER REFERENCES attachments(id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform
ON users(platform_user_id) WHERE platform_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_search ON users(username, display_name);
CREATE INDEX IF NOT EXISTS idx_attachments_chat ON attachments(chat_id, created_at);
