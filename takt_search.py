"""Derived substring index for the SQLite server; original messages stay authoritative."""
import sqlite3
import unicodedata


def normalize(value):
    return unicodedata.normalize('NFKC', str(value or '')).lower().replace('ё', 'е')


SCHEMA = """
CREATE VIRTUAL TABLE IF NOT EXISTS message_search USING fts5(text, tokenize='trigram case_sensitive 1');
CREATE TABLE IF NOT EXISTS message_search_dirty (message_id INTEGER PRIMARY KEY);
CREATE VIEW IF NOT EXISTS message_search_source AS
SELECT m.id, m.deleted_at,
 COALESCE(m.body, '') || ' ' || COALESCE(m.transcript, '') || ' ' || COALESCE(a.original_name, '') || ' ' ||
 COALESCE((SELECT group_concat(original_name, ' ') FROM
   (SELECT a2.original_name FROM message_attachments ma JOIN attachments a2 ON a2.id = ma.attachment_id
    WHERE ma.message_id = m.id ORDER BY ma.position, ma.attachment_id)), '') AS text
FROM messages m LEFT JOIN attachments a ON a.id = m.attachment_id;
CREATE TRIGGER IF NOT EXISTS message_search_insert AFTER INSERT ON messages BEGIN
 INSERT OR IGNORE INTO message_search_dirty VALUES (NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS message_search_update AFTER UPDATE OF body, transcript, attachment_id, deleted_at ON messages BEGIN
 INSERT OR IGNORE INTO message_search_dirty VALUES (NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS message_search_delete AFTER DELETE ON messages BEGIN
 DELETE FROM message_search WHERE rowid = OLD.id;
 DELETE FROM message_search_dirty WHERE message_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS message_search_attachment_insert AFTER INSERT ON message_attachments BEGIN
 INSERT OR IGNORE INTO message_search_dirty VALUES (NEW.message_id);
END;
CREATE TRIGGER IF NOT EXISTS message_search_attachment_delete AFTER DELETE ON message_attachments BEGIN
 INSERT OR IGNORE INTO message_search_dirty VALUES (OLD.message_id);
END;
CREATE TRIGGER IF NOT EXISTS message_search_attachment_update AFTER UPDATE ON message_attachments BEGIN
 INSERT OR IGNORE INTO message_search_dirty VALUES (OLD.message_id);
 INSERT OR IGNORE INTO message_search_dirty VALUES (NEW.message_id);
END;
CREATE TRIGGER IF NOT EXISTS message_search_attachment_rename AFTER UPDATE OF original_name ON attachments BEGIN
 INSERT OR IGNORE INTO message_search_dirty SELECT id FROM messages WHERE attachment_id = NEW.id;
 INSERT OR IGNORE INTO message_search_dirty SELECT message_id FROM message_attachments WHERE attachment_id = NEW.id;
END;
"""


def register(connection):
    def matches(value, *terms):
        text = normalize(value)
        return all(term in text for term in terms)
    connection.create_function('takt_search_matches', -1, matches, deterministic=True)


def refresh(connection, limit=256):
    """Caller holds the SQLite write transaction, so concurrent edits cannot be lost."""
    ids = [row[0] for row in connection.execute('SELECT message_id FROM message_search_dirty ORDER BY message_id LIMIT ?', (limit,))]
    if not ids:
        return 0
    # Selecting IDs first avoids SQLite materializing the entire source view for
    # every batch of a LEFT JOIN (quadratic on large legacy databases).
    placeholders = ','.join('?' for _ in ids)
    rows = connection.execute(f'SELECT id, text, deleted_at FROM message_search_source WHERE id IN ({placeholders})', ids).fetchall()
    connection.executemany('DELETE FROM message_search WHERE rowid = ?', ((message_id,) for message_id in ids))
    connection.executemany('INSERT INTO message_search(rowid, text) VALUES (?, ?)',
                           ((message_id, normalize(text)) for message_id, text, deleted_at in rows if deleted_at is None))
    connection.executemany('DELETE FROM message_search_dirty WHERE message_id = ?', ((message_id,) for message_id in ids))
    return len(ids)


def refresh_batch(connection):
    # A search never commits a transaction owned by the caller. Dirty documents
    # are also searched below, making contention or a partial rebuild harmless.
    if connection.in_transaction or not connection.execute('SELECT 1 FROM message_search_dirty LIMIT 1').fetchone():
        return
    try:
        connection.execute('BEGIN IMMEDIATE')
    except sqlite3.OperationalError as error:
        if 'locked' not in str(error).lower():
            raise
        return
    try:
        refresh(connection)
        connection.commit()
    except Exception:
        connection.rollback()
        raise


def candidates(terms):
    """Exact substring semantics, with FTS accelerating terms of 3+ codepoints."""
    terms = list(dict.fromkeys(term for term in terms if term))
    if not terms:
        return '', []
    indexed = [term for term in terms if len(term) >= 3 and '\x00' not in term]
    conditions, parameters = [], []
    if indexed:
        conditions.append('message_search MATCH ?')
        parameters.append(' AND '.join('"' + term.replace('"', '""') + '"' for term in indexed))
    for term in terms:
        conditions.append('instr(text, ?) > 0')
        parameters.append(term)
    placeholders = ','.join('?' for _ in terms)
    # Exclude stale documents, then search their live contents, including those
    # inserted through maintenance tools or a different server process.
    sql = ('m.id IN (SELECT rowid FROM message_search WHERE ' + ' AND '.join(conditions)
           + ' AND rowid NOT IN (SELECT message_id FROM message_search_dirty)'
           + ' UNION SELECT s.id FROM message_search_dirty d JOIN message_search_source s ON s.id = d.message_id'
           + f' WHERE s.deleted_at IS NULL AND takt_search_matches(s.text, {placeholders}))')
    return sql, parameters + terms


def rebuild(connection):
    """Recompute derived documents in a caller-owned write transaction."""
    connection.execute('INSERT OR IGNORE INTO message_search_dirty SELECT id FROM messages')
    while refresh(connection, 1000):
        pass
