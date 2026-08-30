ALTER TABLE chat_members ADD COLUMN trashed_at TEXT;
--> statement-breakpoint
ALTER TABLE chat_members ADD COLUMN removed_at TEXT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chat_members_user_visibility
ON chat_members(user_id, removed_at, trashed_at, chat_id);
--> statement-breakpoint
PRAGMA optimize;
