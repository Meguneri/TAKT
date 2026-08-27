ALTER TABLE messages ADD COLUMN deleted_at TEXT;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN transcript TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN client_id TEXT;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS drafts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, chat_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS chat_invites (
  token TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  public_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  revoked_at TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  initiator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('audio', 'video')),
  status TEXT NOT NULL CHECK (status IN ('ringing', 'active', 'declined', 'ended')),
  created_at TEXT NOT NULL,
  ended_at TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS call_signals (
  id INTEGER PRIMARY KEY,
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client
ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_reactions_message ON message_reactions(message_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_drafts_user_updated ON drafts(user_id, updated_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_invites_chat ON chat_invites(chat_id, expires_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sessions_user_seen ON app_sessions(user_id, last_seen);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_calls_chat_created ON calls(chat_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_call_signals_call_id ON call_signals(call_id, id);
--> statement-breakpoint
PRAGMA optimize;
