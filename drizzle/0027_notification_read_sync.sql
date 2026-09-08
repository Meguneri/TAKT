ALTER TABLE native_push_subscriptions ADD COLUMN read_sync INTEGER NOT NULL DEFAULT 0;
INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(27, '0027_notification_read_sync', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
PRAGMA user_version = 27;
