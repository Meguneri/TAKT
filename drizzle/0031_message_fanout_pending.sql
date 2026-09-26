CREATE TABLE IF NOT EXISTS message_fanout_pending (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS trg_message_fanout_pending
  AFTER INSERT ON messages
  BEGIN
    INSERT INTO message_fanout_pending(message_id, created_at) VALUES (NEW.id, NEW.created_at);
  END;
--> statement-breakpoint
INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(31, '0031_message_fanout_pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 31;
