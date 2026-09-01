CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (16, '0016_backup_baseline', CURRENT_TIMESTAMP);
--> statement-breakpoint
PRAGMA optimize;
