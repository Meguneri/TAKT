ALTER TABLE messages ADD COLUMN reply_quote TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE drafts ADD COLUMN reply_quote TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES(37, '0037_reply_quotes', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 37;
