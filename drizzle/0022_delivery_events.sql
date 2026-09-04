DROP INDEX IF EXISTS idx_realtime_events_user_cursor;
--> statement-breakpoint
DROP INDEX IF EXISTS idx_realtime_events_created;
--> statement-breakpoint
ALTER TABLE realtime_events RENAME TO realtime_events_v21;
--> statement-breakpoint
CREATE TABLE realtime_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'chat', 'delivery', 'read', 'typing', 'presence', 'call')),
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO realtime_events (id, user_id, chat_id, kind, payload, created_at)
SELECT id, user_id, chat_id, kind, payload, created_at FROM realtime_events_v21;
--> statement-breakpoint
DROP TABLE realtime_events_v21;
--> statement-breakpoint
CREATE INDEX idx_realtime_events_user_cursor ON realtime_events(user_id, id);
--> statement-breakpoint
CREATE INDEX idx_realtime_events_created ON realtime_events(created_at);
--> statement-breakpoint
INSERT OR REPLACE INTO schema_migrations (version, name, applied_at)
VALUES (22, '0022_delivery_events', datetime('now'));
--> statement-breakpoint
PRAGMA optimize;
