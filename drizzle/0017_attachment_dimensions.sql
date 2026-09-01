ALTER TABLE attachments ADD COLUMN width INTEGER;
ALTER TABLE attachments ADD COLUMN height INTEGER;

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (17, '0017_attachment_dimensions', datetime('now'));

PRAGMA optimize;
