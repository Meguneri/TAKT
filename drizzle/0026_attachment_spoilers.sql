ALTER TABLE attachments ADD COLUMN spoiler INTEGER NOT NULL DEFAULT 0;
INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(26, '0026_attachment_spoilers', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
PRAGMA user_version = 26;
