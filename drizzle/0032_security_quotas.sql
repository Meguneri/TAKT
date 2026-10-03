CREATE TABLE IF NOT EXISTS realtime_poll_leases (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_realtime_poll_leases_user ON realtime_poll_leases(user_id, expires_at);
--> statement-breakpoint
-- Atomic limits also cover concurrent requests and legacy rows.
CREATE TRIGGER IF NOT EXISTS trg_mls_retained_quota BEFORE INSERT ON mls_key_packages
WHEN NOT EXISTS (SELECT 1 FROM mls_key_packages WHERE reference = NEW.reference)
AND ((SELECT COUNT(*) FROM mls_key_packages WHERE user_id = NEW.user_id) >= 500
  OR (SELECT COUNT(*) FROM mls_key_packages WHERE device_id = NEW.device_id) >= 100)
BEGIN SELECT RAISE(ABORT, 'KEY_PACKAGE_QUOTA'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS trg_push_retained_quota BEFORE INSERT ON push_subscriptions
WHEN NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = NEW.endpoint AND user_id = NEW.user_id)
AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS trg_push_transfer_quota BEFORE UPDATE OF user_id ON push_subscriptions
WHEN NEW.user_id != OLD.user_id AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT'); END;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS attachment_storage_reservations (
    storage_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size INTEGER NOT NULL CHECK(size >= 0), created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_attachment_storage_reservations_user ON attachment_storage_reservations(user_id);
--> statement-breakpoint
INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at)
SELECT storage_key, uploader_id, size, created_at FROM attachments;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS trg_attachment_storage_quota BEFORE INSERT ON attachment_storage_reservations
WHEN NOT EXISTS (SELECT 1 FROM attachment_storage_reservations WHERE storage_key = NEW.storage_key)
AND ((SELECT COUNT(*) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) >= 10000
 OR (SELECT COALESCE(SUM(size), 0) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) + NEW.size > 10737418240)
BEGIN SELECT RAISE(ABORT, 'STORAGE_QUOTA'); END;
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (32, 'security_quotas', datetime('now'));
--> statement-breakpoint
PRAGMA user_version = 32;
