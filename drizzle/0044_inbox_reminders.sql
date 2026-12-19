-- Coalesce ordinary alerts by chat. Explicit reminders belong to individual
-- messages and may become due together while the client is offline.
DROP INDEX IF EXISTS idx_inbox_one_active_chat;
--> statement-breakpoint
CREATE UNIQUE INDEX idx_inbox_one_active_chat ON inbox_items(user_id, chat_id)
WHERE status = 'active' AND kind <> 'reminder';
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version,name,applied_at)
VALUES(44,'0044_inbox_reminders',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
--> statement-breakpoint
PRAGMA user_version = 44;
