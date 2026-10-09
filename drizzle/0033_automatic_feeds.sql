ALTER TABLE chats ADD COLUMN feed_key TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_feed_key ON chats(feed_key) WHERE feed_key IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS feed_poll_state (
  feed_key TEXT PRIMARY KEY,
  next_poll_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  etag TEXT,
  last_modified TEXT,
  last_success_at TEXT,
  last_error TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS feed_items (
  feed_key TEXT NOT NULL,
  item_key TEXT NOT NULL,
  source_url TEXT NOT NULL,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (feed_key, item_key),
  UNIQUE (feed_key, source_url)
);
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES (33, '0033_automatic_feeds', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 33;
