CREATE TABLE IF NOT EXISTS profile_avatar_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('uploaded', 'deleted')),
  content_type TEXT,
  size INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profile_avatar_events_user_created
  ON profile_avatar_events(user_id, created_at, id);
INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(28, '0028_profile_avatar_events', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
PRAGMA user_version = 28;
