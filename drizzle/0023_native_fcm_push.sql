CREATE TABLE IF NOT EXISTS native_push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('android')),
    token TEXT NOT NULL UNIQUE,
    refresh_secret_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    UNIQUE(device_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_native_push_subscriptions_user
ON native_push_subscriptions(user_id, last_used_at);

INSERT OR REPLACE INTO schema_migrations (version, name, applied_at)
VALUES (23, '0023_native_fcm_push', datetime('now'));

PRAGMA optimize;
