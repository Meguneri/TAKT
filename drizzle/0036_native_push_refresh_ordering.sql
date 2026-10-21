-- A registration key scopes a monotonic token refresh sequence. New authenticated
-- registrations rotate the key and reset this counter; legacy APKs use zero.
ALTER TABLE native_push_subscriptions ADD COLUMN refresh_version INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES(36, '0036_native_push_refresh_ordering', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 36;
