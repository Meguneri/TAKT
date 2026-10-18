CREATE TABLE IF NOT EXISTS emoji_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, emoji)
);
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES (34, '0034_emoji_favorites', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 34;
