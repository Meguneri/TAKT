ALTER TABLE push_deliveries ADD COLUMN event_id INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES (40, '0040_reaction_notifications', CURRENT_TIMESTAMP);
