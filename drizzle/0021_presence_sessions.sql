CREATE TABLE IF NOT EXISTS user_presence_sessions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  presence_id TEXT NOT NULL,
  active_until INTEGER NOT NULL,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (user_id, presence_id)
);

CREATE INDEX IF NOT EXISTS idx_presence_sessions_expiry
  ON user_presence_sessions(active_until, user_id);

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (21, '0021_presence_sessions', CURRENT_TIMESTAMP);

PRAGMA optimize;
