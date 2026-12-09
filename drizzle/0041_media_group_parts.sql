CREATE TABLE IF NOT EXISTS media_group_parts (
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    total INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL UNIQUE REFERENCES attachments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    kind TEXT NOT NULL,
    transcript TEXT NOT NULL,
    reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    reply_quote TEXT NOT NULL,
    created_at TEXT NOT NULL,
    published_here INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (sender_id, client_id, position),
    CHECK (position >= 0 AND position < total AND total BETWEEN 2 AND 20)
);
CREATE TRIGGER IF NOT EXISTS trg_media_group_publish AFTER INSERT ON media_group_parts
WHEN (SELECT COUNT(*) FROM media_group_parts
      WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id) = NEW.total
BEGIN
    INSERT INTO messages
        (chat_id, sender_id, body, kind, attachment_id, transcript, reply_to_id, reply_quote, client_id, created_at)
    SELECT chat_id, sender_id, body, kind, attachment_id, transcript,
           CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id=media_group_parts.reply_to_id AND deleted_at IS NULL)
                THEN reply_to_id END,
           CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id=media_group_parts.reply_to_id AND deleted_at IS NULL)
                THEN reply_quote ELSE '' END,
           client_id, NEW.created_at
    FROM media_group_parts
    WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id AND position=0;
    INSERT INTO message_attachments (message_id, attachment_id, position)
    SELECT m.id, p.attachment_id, p.position
    FROM media_group_parts p JOIN messages m
        ON m.sender_id=p.sender_id AND m.client_id=p.client_id
    WHERE p.sender_id=NEW.sender_id AND p.client_id=NEW.client_id;
    UPDATE media_group_parts SET published_here=1
    WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id AND position=NEW.position;
END;

INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
VALUES (41, '0041_media_group_parts', CURRENT_TIMESTAMP);
