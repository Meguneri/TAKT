CREATE TABLE IF NOT EXISTS media_favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gif', 'sticker')),
  url TEXT NOT NULL,
  preview_url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider, provider_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_media_favorites_user_created
ON media_favorites(user_id, created_at DESC);
--> statement-breakpoint
PRAGMA optimize;
