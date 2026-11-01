ALTER TABLE user_appearance_settings RENAME TO user_appearance_settings_v38;
--> statement-breakpoint
CREATE TABLE user_appearance_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL CHECK (theme IN ('dark','graphite','cosmos','kda-firestar','light')),
    message_color TEXT NOT NULL CHECK (message_color IN ('auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum')),
    updated_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO user_appearance_settings SELECT user_id,theme,message_color,updated_at FROM user_appearance_settings_v38;
--> statement-breakpoint
DROP TABLE user_appearance_settings_v38;
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version,name,applied_at)
VALUES(39,'0039_kda_firestar_theme',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
--> statement-breakpoint
PRAGMA user_version = 39;
