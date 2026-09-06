CREATE TABLE IF NOT EXISTS user_appearance_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL CHECK (theme IN ('dark', 'graphite', 'cosmos', 'light')),
    message_color TEXT NOT NULL CHECK (message_color IN ('auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite')),
    updated_at TEXT NOT NULL
);

INSERT OR REPLACE INTO schema_migrations (version, name, applied_at)
VALUES (24, '0024_appearance_preferences', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

PRAGMA user_version = 24;
PRAGMA optimize;
