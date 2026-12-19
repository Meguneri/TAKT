ALTER TABLE user_appearance_settings RENAME TO user_appearance_settings_v42;
--> statement-breakpoint
CREATE TABLE user_appearance_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL CHECK (theme IN ('dark','graphite','cosmos','kda-firestar','aurora','aestryon','light')),
    message_color TEXT NOT NULL CHECK (message_color IN ('auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum')),
    updated_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO user_appearance_settings SELECT user_id,theme,message_color,updated_at FROM user_appearance_settings_v42;
--> statement-breakpoint
DROP TABLE user_appearance_settings_v42;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_messages_saved_source ON messages(chat_id, forwarded_from_id, id) WHERE forwarded_from_id IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version,name,applied_at)
VALUES(43,'0043_aurora_saved',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
--> statement-breakpoint
PRAGMA user_version = 43;
