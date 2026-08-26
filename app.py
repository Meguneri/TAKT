from __future__ import annotations

import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from flask import Flask, Response, current_app, g, jsonify, make_response, render_template, request


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    avatar TEXT NOT NULL,
    accent TEXT NOT NULL DEFAULT 'blue',
    muted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice', 'system')),
    reply_to_id INTEGER REFERENCES messages(id),
    created_at TEXT NOT NULL,
    edited_at TEXT
);

CREATE TABLE IF NOT EXISTS inbox_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'reply',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'later', 'done')),
    remind_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_created
ON messages(chat_id, created_at);

CREATE INDEX IF NOT EXISTS idx_inbox_user_status
ON inbox_items(user_id, status);
"""


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        database = str(current_app.config["DATABASE"])
        connection = sqlite3.connect(database)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        g.db = connection
    return g.db


def close_db(_: BaseException | None = None) -> None:
    connection = g.pop("db", None)
    if connection is not None:
        connection.close()


def init_database(app: Flask) -> None:
    database = Path(str(app.config["DATABASE"]))
    database.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(database)
    connection.executescript(SCHEMA)
    seed_database(connection)
    connection.execute("PRAGMA optimize")
    connection.commit()
    connection.close()


def seed_database(connection: sqlite3.Connection) -> None:
    if connection.execute("SELECT 1 FROM users LIMIT 1").fetchone():
        return

    now = utc_now()
    connection.executemany(
        "INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)",
        [
            (1, "alexey", "Алексей Соколов", "АС", now),
            (2, "anton", "Антон", "А", now),
            (3, "mama", "Мама", "М", now),
            (4, "sergey", "Сергей", "С", now),
            (5, "andrey", "Андрей", "А", now),
        ],
    )
    connection.executemany(
        "INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (1, "Антон", "direct", "А", "blue", now),
            (2, "Семья", "group", "С", "peach", now),
            (3, "Рабочая группа", "group", "РГ", "lilac", now),
            (4, "Дизайн‑проект", "group", "ДП", "mint", now),
            (5, "Маркетинг", "group", "М", "blue", now),
        ],
    )
    connection.executemany(
        "INSERT INTO chat_members (chat_id, user_id, role) VALUES (?, ?, ?)",
        [
            (1, 1, "member"), (1, 2, "member"),
            (2, 1, "member"), (2, 3, "member"),
            (3, 1, "member"), (3, 2, "member"), (3, 4, "admin"),
            (4, 1, "member"), (4, 5, "member"),
            (5, 1, "member"), (5, 4, "member"),
        ],
    )
    messages = [
        (1, 1, 2, "Доброе утро! Я сверил цифры по августу. Сможешь сегодня прислать итоговую таблицу?", "text", None, now),
        (2, 1, 1, "Да, отправлю после финальной сверки.", "text", 1, now),
        (3, 1, 2, "Проверь, пожалуйста, ещё вкладку с расходами. Если всё сходится, отправь финальную версию до пяти.", "voice", None, now),
        (4, 2, 3, "Окей, тогда собираемся завтра в 19:00.", "text", None, now),
        (5, 3, 4, "Встречу перенесли на четверг, 16:30. Финальный макет лежит в файлах.", "text", None, now),
        (6, 4, 5, "Согласен с правками. Обновлю макет после обеда.", "text", None, now),
        (7, 5, 4, "План встречи готов, приглашения отправлены.", "text", None, now),
    ]
    connection.executemany(
        "INSERT INTO messages (id, chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        messages,
    )
    connection.executemany(
        "INSERT INTO inbox_items (id, user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)",
        [
            (1, 1, 1, 1, "reply", now),
            (2, 1, 3, 5, "summary", now),
            (3, 1, 2, 4, "call", now),
            (4, 1, 4, 6, "later", now),
        ],
    )


def require_membership(connection: sqlite3.Connection, chat_id: int, user_id: int = 1) -> bool:
    return connection.execute(
        "SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?",
        (chat_id, user_id),
    ).fetchone() is not None


def serialize_message(row: sqlite3.Row, current_user_id: int = 1) -> dict[str, Any]:
    return {
        "id": row["id"],
        "chat_id": row["chat_id"],
        "body": row["body"],
        "kind": row["kind"],
        "reply_to_id": row["reply_to_id"],
        "created_at": row["created_at"],
        "mine": row["sender_id"] == current_user_id,
        "sender": row["display_name"],
        "avatar": row["avatar"],
    }


def create_app(test_config: dict[str, object] | None = None) -> Flask:
    app = Flask(__name__, instance_relative_config=True)
    app.config.from_mapping(
        TESTING=False,
        DATABASE=os.getenv("TAKT_DATABASE", str(Path(app.instance_path) / "takt.sqlite3")),
        MAX_CONTENT_LENGTH=16 * 1024 * 1024,
    )
    if test_config:
        app.config.update(test_config)

    app.teardown_appcontext(close_db)
    init_database(app)

    @app.get("/")
    @app.get("/messenger")
    def messenger() -> Response:
        response = make_response(render_template("messenger.html"))
        response.headers["Cache-Control"] = "no-store"
        response.headers["Permissions-Policy"] = (
            "geolocation=(), camera=(), microphone=(self), payment=(), usb=()"
        )
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; base-uri 'self'; object-src 'none'; "
            "frame-ancestors 'none'; form-action 'self'; script-src 'self'; "
            "style-src 'self'; font-src 'self'; img-src 'self' data: blob:; "
            "media-src 'self' blob:; connect-src 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.get("/api/state")
    def api_state() -> Response:
        connection = get_db()
        user = connection.execute(
            "SELECT id, username, display_name, avatar FROM users WHERE id = 1"
        ).fetchone()
        chats = connection.execute(
            """
            SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted,
                   m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
                   COALESCE((SELECT COUNT(*) FROM inbox_items i
                             WHERE i.chat_id = c.id AND i.user_id = 1 AND i.status = 'active'), 0) AS attention_count
            FROM chats c
            JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = 1
            LEFT JOIN messages m ON m.id = (
                SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1
            )
            ORDER BY COALESCE(m.created_at, c.created_at) DESC, c.id
            """
        ).fetchall()
        inbox = connection.execute(
            """
            SELECT i.id, i.chat_id, i.kind, i.status, i.remind_at, i.note,
                   c.title, c.avatar, c.accent, m.body, m.created_at
            FROM inbox_items i
            JOIN chats c ON c.id = i.chat_id
            LEFT JOIN messages m ON m.id = i.message_id
            WHERE i.user_id = 1 AND i.status = 'active'
            ORDER BY i.created_at DESC, i.id DESC
            """
        ).fetchall()
        return jsonify(
            {
                "current_user": dict(user),
                "chats": [dict(row) for row in chats],
                "inbox": [dict(row) for row in inbox],
            }
        )

    @app.get("/api/chats/<int:chat_id>/messages")
    def api_messages(chat_id: int) -> Response | tuple[Response, int]:
        connection = get_db()
        if not require_membership(connection, chat_id):
            return jsonify({"error": "Диалог не найден"}), 404
        chat = connection.execute(
            "SELECT id, title, kind, avatar, accent, muted FROM chats WHERE id = ?",
            (chat_id,),
        ).fetchone()
        rows = connection.execute(
            """
            SELECT m.*, u.display_name, u.avatar
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            WHERE m.chat_id = ?
            ORDER BY m.created_at, m.id
            LIMIT 300
            """,
            (chat_id,),
        ).fetchall()
        return jsonify({"chat": dict(chat), "messages": [serialize_message(row) for row in rows]})

    @app.post("/api/chats/<int:chat_id>/messages")
    def api_send_message(chat_id: int) -> Response | tuple[Response, int]:
        connection = get_db()
        if not require_membership(connection, chat_id):
            return jsonify({"error": "Диалог не найден"}), 404
        payload = request.get_json(silent=True) or {}
        body = str(payload.get("body", "")).strip()
        if not body:
            return jsonify({"error": "Сообщение не может быть пустым"}), 400
        if len(body) > 4000:
            return jsonify({"error": "Сообщение длиннее 4000 символов"}), 400
        reply_to_id = payload.get("reply_to_id")
        if not isinstance(reply_to_id, int):
            reply_to_id = None
        created_at = utc_now()
        cursor = connection.execute(
            "INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, 1, ?, 'text', ?, ?)",
            (chat_id, body, reply_to_id, created_at),
        )
        connection.commit()
        row = connection.execute(
            """
            SELECT m.*, u.display_name, u.avatar
            FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?
            """,
            (cursor.lastrowid,),
        ).fetchone()
        return jsonify({"message": serialize_message(row)}), 201

    @app.patch("/api/inbox/<int:item_id>")
    def api_update_inbox(item_id: int) -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        status = payload.get("status")
        if status not in {"active", "later", "done"}:
            return jsonify({"error": "Неизвестный статус"}), 400
        note = str(payload.get("note", "")).strip()[:500]
        remind_at = str(payload.get("remind_at", "")).strip()[:100] or None
        connection = get_db()
        cursor = connection.execute(
            """
            UPDATE inbox_items SET status = ?, note = ?, remind_at = ?
            WHERE id = ? AND user_id = 1
            """,
            (status, note, remind_at, item_id),
        )
        connection.commit()
        if not cursor.rowcount:
            return jsonify({"error": "Элемент входящих не найден"}), 404
        return jsonify({"ok": True, "id": item_id, "status": status})

    @app.get("/api/search")
    def api_search() -> Response:
        query = request.args.get("q", "").strip()
        if len(query) < 2:
            return jsonify({"query": query, "results": []})
        connection = get_db()
        tokens = [token for token in query.replace("?", "").split() if len(token) > 2][:4]
        needle = tokens[-1] if tokens else query
        rows = connection.execute(
            """
            SELECT m.*, u.display_name, u.avatar, c.title AS chat_title
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            JOIN chats c ON c.id = m.chat_id
            JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = 1
            WHERE lower(m.body) LIKE lower(?)
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT 20
            """,
            (f"%{needle}%",),
        ).fetchall()
        results = [serialize_message(row) | {"chat_title": row["chat_title"]} for row in rows]
        return jsonify({"query": query, "results": results})

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.getenv("PORT", "6768")), debug=False)
