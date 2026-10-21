-- Additive schema; recovery and durable push execution are VPS capabilities.
CREATE TABLE IF NOT EXISTS account_security (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    recovery_hash TEXT,
    recovery_created_at TEXT,
    recovery_used_at TEXT,
    deleted_at TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS moderation_audit (
    id INTEGER PRIMARY KEY,
    report_id INTEGER NOT NULL REFERENCES abuse_reports(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('submitted', 'dismiss', 'remove_message')),
    created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_moderation_audit_report ON moderation_audit(report_id, id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS push_deliveries (
    id INTEGER PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel TEXT NOT NULL CHECK(channel IN ('native', 'web')),
    subscription_id INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    subscription_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'leased', 'sent', 'skipped', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    available_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    lease_until REAL NOT NULL DEFAULT 0,
    lease_token TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    UNIQUE(message_id, channel, subscription_id, subscription_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_push_deliveries_due ON push_deliveries(status, available_at, lease_until);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_push_deliveries_expiry ON push_deliveries(expires_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS operational_latency_histograms (
    bucket_start INTEGER NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms')),
    dimension TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'unknown',
    release TEXT NOT NULL DEFAULT 'unknown',
    upper_bound_ms INTEGER NOT NULL CHECK (upper_bound_ms > 0),
    sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
    value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
    PRIMARY KEY (bucket_start, metric, dimension, platform, release, upper_bound_ms)
);
--> statement-breakpoint
INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES (35, '0035_reliability_account_safety', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
PRAGMA user_version = 35;
