from __future__ import annotations

import hmac
import os
import re
import secrets
import sqlite3
import uuid
from datetime import UTC, datetime
from functools import wraps
from pathlib import Path
from typing import Any, Callable, TypeVar

from flask import (
    Flask,
    Response,
    current_app,
    g,
    jsonify,
    make_response,
    render_template,
    request,
    send_file,
    session,
)
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL,
    password_hash TEXT,
    platform_user_id TEXT UNIQUE,
    bio TEXT NOT NULL DEFAULT '',
    last_seen TEXT,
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
    joined_at TEXT,
    PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice', 'system')),
    reply_to_id INTEGER REFERENCES messages(id),
    attachment_id INTEGER REFERENCES attachments(id),
    created_at TEXT NOT NULL,
    read_at TEXT,
    edited_at TEXT
);
CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    uploader_id INTEGER NOT NULL REFERENCES users(id),
    storage_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'voice')),
    created_at TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS chat_read_state (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_inbox_user_status ON inbox_items(user_id, status);
CREATE INDEX IF NOT EXISTS idx_users_search ON users(username, display_name);
CREATE INDEX IF NOT EXISTS idx_attachments_chat ON attachments(chat_id, created_at);
"""

ALLOWED_UPLOAD_TYPES = {
    "application/pdf", "application/zip", "audio/mpeg", "audio/mp4", "audio/ogg",
    "audio/wav", "audio/webm", "image/gif", "image/jpeg", "image/png", "image/webp",
    "text/plain", "video/mp4", "video/webm",
}
DEFAULT_SECRET_KEY = "takt-local-development-secret-change-me"
NEXT_SESSION_REMINDER_PREFIX = "next-session:"
TEST_COMPANION_PLATFORM_ID = "takt:test-companion"
TEST_COMPANION_USERNAME = "takt_test_companion"
TEST_COMPANION_NAME = "Мира · тест"
TEST_COMPANION_GREETING = (
    "Привет! Я Мира, тестовый собеседник Такта. Напиши мне — "
    "я прочитаю сообщение и сразу отвечу."
)
F = TypeVar("F", bound=Callable[..., Any])


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def env_flag(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def normalize_reminder(value: object) -> str | None:
    raw = str(value or "").strip()
    if raw.startswith(NEXT_SESSION_REMINDER_PREFIX):
        return raw[:100]
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC).isoformat(timespec="seconds")


def avatar_for(name: str) -> str:
    words = [word for word in re.split(r"\s+", name.strip()) if word]
    return "".join(word[0].upper() for word in words[:2]) or "Т"


def normalize_username(value: str) -> str:
    return value.strip().lower().lstrip("@")


def valid_username(value: str) -> bool:
    return 3 <= len(value) <= 32 and all(char.isalnum() or char == "_" for char in value)


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        connection = sqlite3.connect(str(current_app.config["DATABASE"]))
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        g.db = connection
    return g.db


def close_db(_: BaseException | None = None) -> None:
    connection = g.pop("db", None)
    if connection is not None:
        connection.close()


def table_columns(connection: sqlite3.Connection, table: str) -> set[str]:
    return {str(row[1]) for row in connection.execute(f"PRAGMA table_info({table})")}


def migrate_database(connection: sqlite3.Connection) -> None:
    for name, definition in (
        ("password_hash", "TEXT"), ("platform_user_id", "TEXT"),
        ("bio", "TEXT NOT NULL DEFAULT ''"), ("last_seen", "TEXT"),
    ):
        if name not in table_columns(connection, "users"):
            connection.execute(f"ALTER TABLE users ADD COLUMN {name} {definition}")
    if "joined_at" not in table_columns(connection, "chat_members"):
        connection.execute("ALTER TABLE chat_members ADD COLUMN joined_at TEXT")
    if "attachment_id" not in table_columns(connection, "messages"):
        connection.execute("ALTER TABLE messages ADD COLUMN attachment_id INTEGER REFERENCES attachments(id)")
    if "read_at" not in table_columns(connection, "messages"):
        connection.execute("ALTER TABLE messages ADD COLUMN read_at TEXT")
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform ON users(platform_user_id) WHERE platform_user_id IS NOT NULL"
    )
    connection.execute(
        """
        DELETE FROM inbox_items
        WHERE status = 'active' AND id NOT IN (
            SELECT MAX(id) FROM inbox_items WHERE status = 'active' GROUP BY user_id, chat_id
        )
        """
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_one_active_chat ON inbox_items(user_id, chat_id) WHERE status = 'active'"
    )


def init_database(app: Flask) -> None:
    database = Path(str(app.config["DATABASE"]))
    database.parent.mkdir(parents=True, exist_ok=True)
    Path(str(app.config["UPLOAD_FOLDER"])).mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA foreign_keys = ON")
    had_chat_read_state = connection.execute(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chat_read_state'"
    ).fetchone() is not None
    connection.executescript(SCHEMA)
    migrate_database(connection)
    if app.config["DEMO_MODE"]:
        seed_database(connection)
    if not had_chat_read_state:
        connection.execute(
            """
            INSERT OR IGNORE INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
            SELECT cm.user_id, cm.chat_id, COALESCE(MAX(m.id), 0), ?
            FROM chat_members cm LEFT JOIN messages m ON m.chat_id = cm.chat_id
            GROUP BY cm.user_id, cm.chat_id
            """,
            (utc_now(),),
        )
    connection.execute("PRAGMA optimize")
    connection.commit()
    connection.close()


def seed_database(connection: sqlite3.Connection) -> None:
    now = utc_now()
    if connection.execute("SELECT 1 FROM users LIMIT 1").fetchone():
        connection.execute(
            "UPDATE users SET password_hash = COALESCE(password_hash, ?), last_seen = COALESCE(last_seen, ?) WHERE platform_user_id IS NULL",
            (generate_password_hash("demo12345"), now),
        )
        return
    demo_hash = generate_password_hash("demo12345")
    connection.executemany(
        "INSERT INTO users (id, username, display_name, avatar, password_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (1, "alexey", "Алексей Соколов", "АС", demo_hash, now, now),
            (2, "anton", "Антон", "А", demo_hash, now, now),
            (3, "mama", "Мама", "М", demo_hash, now, now),
            (4, "sergey", "Сергей", "С", demo_hash, now, now),
            (5, "andrey", "Андрей", "А", demo_hash, now, now),
        ],
    )
    connection.executemany(
        "INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (1, "Личный диалог", "direct", "А", "blue", now),
            (2, "Семья", "group", "С", "peach", now),
            (3, "Рабочая группа", "group", "РГ", "lilac", now),
            (4, "Дизайн‑проект", "group", "ДП", "mint", now),
            (5, "Маркетинг", "group", "М", "blue", now),
        ],
    )
    memberships = [
        (1, 1, "member"), (1, 2, "member"), (2, 1, "member"), (2, 3, "member"),
        (3, 1, "member"), (3, 2, "member"), (3, 4, "admin"),
        (4, 1, "member"), (4, 5, "member"), (5, 1, "member"), (5, 4, "member"),
    ]
    connection.executemany(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
        [(chat_id, user_id, role, now) for chat_id, user_id, role in memberships],
    )
    connection.executemany(
        "INSERT INTO messages (id, chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (1, 1, 2, "Доброе утро! Я сверил цифры по августу. Сможешь сегодня прислать итоговую таблицу?", "text", None, now),
            (2, 1, 1, "Да, отправлю после финальной сверки.", "text", 1, now),
            (3, 1, 2, "Проверь, пожалуйста, ещё вкладку с расходами. Если всё сходится, отправь финальную версию до пяти.", "voice", None, now),
            (4, 2, 3, "Окей, тогда собираемся завтра в 19:00.", "text", None, now),
            (5, 3, 4, "Встречу перенесли на четверг, 16:30. Финальный макет лежит в файлах.", "text", None, now),
            (6, 4, 5, "Согласен с правками. Обновлю макет после обеда.", "text", None, now),
            (7, 5, 4, "План встречи готов, приглашения отправлены.", "text", None, now),
        ],
    )
    connection.executemany(
        "INSERT INTO inbox_items (id, user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)",
        [(1, 1, 1, 1, "reply", now), (2, 1, 3, 5, "summary", now),
         (3, 1, 2, 4, "call", now), (4, 1, 4, 6, "later", now)],
    )


def current_user_id() -> int | None:
    value = session.get("user_id")
    return value if isinstance(value, int) else None


def establish_session(user_id: int) -> str:
    session.clear()
    session["user_id"] = user_id
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    return str(session["csrf_token"])


def reactivate_due_inbox(connection: sqlite3.Connection, user_id: int) -> int:
    superseded = connection.execute(
        """
        UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
        WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at IS NOT NULL
          AND postponed.remind_at NOT LIKE ? AND postponed.remind_at <= ?
          AND EXISTS (
            SELECT 1 FROM inbox_items active
            WHERE active.user_id = postponed.user_id AND active.chat_id = postponed.chat_id
              AND active.status = 'active'
          )
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%", utc_now()),
    )
    reactivated = connection.execute(
        """
        UPDATE inbox_items SET status = 'active', remind_at = NULL
        WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL
          AND remind_at NOT LIKE ? AND remind_at <= ?
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%", utc_now()),
    )
    return superseded.rowcount + reactivated.rowcount


def reactivate_next_session_inbox(connection: sqlite3.Connection, user_id: int) -> int:
    superseded = connection.execute(
        """
        UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
        WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at LIKE ?
          AND EXISTS (
            SELECT 1 FROM inbox_items active
            WHERE active.user_id = postponed.user_id AND active.chat_id = postponed.chat_id
              AND active.status = 'active'
          )
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%"),
    )
    reactivated = connection.execute(
        """
        UPDATE inbox_items SET status = 'active', remind_at = NULL
        WHERE user_id = ? AND status = 'later' AND remind_at LIKE ?
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%"),
    )
    return superseded.rowcount + reactivated.rowcount


def login_required(view: F) -> F:
    @wraps(view)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        if current_user_id() is None:
            return jsonify({"error": "Войдите в Такт", "code": "AUTH_REQUIRED"}), 401
        return view(*args, **kwargs)
    return wrapped  # type: ignore[return-value]


def csrf_required(view: F) -> F:
    @wraps(view)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        expected = str(session.get("csrf_token", ""))
        received = request.headers.get("X-CSRF-Token", "")
        if not expected or not hmac.compare_digest(expected, received):
            return jsonify({"error": "Сеанс устарел. Обновите страницу", "code": "CSRF"}), 403
        return view(*args, **kwargs)
    return wrapped  # type: ignore[return-value]


def require_membership(connection: sqlite3.Connection, chat_id: int, user_id: int) -> bool:
    return connection.execute(
        "SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?", (chat_id, user_id)
    ).fetchone() is not None


def serialize_user(row: sqlite3.Row) -> dict[str, Any]:
    return {"id": row["id"], "username": row["username"], "display_name": row["display_name"], "avatar": row["avatar"]}


def serialize_message(row: sqlite3.Row, user_id: int) -> dict[str, Any]:
    attachment = None
    if row["attachment_id"]:
        attachment = {
            "id": row["attachment_id"], "name": row["original_name"],
            "content_type": row["content_type"], "size": row["attachment_size"],
            "kind": row["attachment_kind"], "url": f"/api/attachments/{row['attachment_id']}",
        }
    return {
        "id": row["id"], "chat_id": row["chat_id"], "body": row["body"], "kind": row["kind"],
        "reply_to_id": row["reply_to_id"], "created_at": row["created_at"], "read_at": row["read_at"],
        "mine": row["sender_id"] == user_id, "sender": row["display_name"],
        "avatar": row["avatar"], "attachment": attachment,
        "reply": {
            "id": row["reply_to_id"], "body": row["reply_body"], "sender": row["reply_sender"],
        } if row["reply_to_id"] else None,
    }


def chat_for_user(connection: sqlite3.Connection, row: sqlite3.Row, user_id: int) -> dict[str, Any]:
    result = dict(row)
    result["test_companion"] = False
    if result["kind"] == "direct":
        other = connection.execute(
            "SELECT u.display_name, u.avatar, u.platform_user_id FROM users u JOIN chat_members cm ON cm.user_id = u.id WHERE cm.chat_id = ? AND u.id != ? LIMIT 1",
            (result["id"], user_id),
        ).fetchone()
        if other:
            result["title"], result["avatar"] = other["display_name"], other["avatar"]
            result["test_companion"] = other["platform_user_id"] == TEST_COMPANION_PLATFORM_ID
    return result


def message_select(where: str) -> str:
    return f"""
        SELECT m.*, u.display_name, u.avatar, a.original_name, a.content_type,
               a.size AS attachment_size, a.kind AS attachment_kind,
               quoted.body AS reply_body, quoted_sender.display_name AS reply_sender
        FROM messages m JOIN users u ON u.id = m.sender_id
        LEFT JOIN attachments a ON a.id = m.attachment_id
        LEFT JOIN messages quoted ON quoted.id = m.reply_to_id
        LEFT JOIN users quoted_sender ON quoted_sender.id = quoted.sender_id
        WHERE {where}
    """


def notify_chat_members(connection: sqlite3.Connection, chat_id: int, message_id: int, sender_id: int, created_at: str) -> None:
    connection.execute(
        """
        INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
        SELECT cm.user_id, ?, ?, 'reply', 'active', ?
        FROM chat_members cm
        JOIN chats c ON c.id = cm.chat_id
        JOIN users recipient ON recipient.id = cm.user_id
        JOIN messages incoming ON incoming.id = ?
        LEFT JOIN messages quoted ON quoted.id = incoming.reply_to_id
        WHERE cm.chat_id = ? AND cm.user_id != ?
          AND (
              c.kind = 'direct'
              OR quoted.sender_id = cm.user_id
              OR instr(lower(incoming.body), '@' || lower(recipient.username)) > 0
          )
        ON CONFLICT(user_id, chat_id) WHERE status = 'active'
        DO UPDATE SET message_id = excluded.message_id, kind = excluded.kind,
                      created_at = excluded.created_at, remind_at = NULL, note = ''
        """,
        (chat_id, message_id, created_at, message_id, chat_id, sender_id),
    )


def ensure_test_companion(connection: sqlite3.Connection, user_id: int) -> int:
    companion = connection.execute(
        "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
    ).fetchone()
    if not companion:
        now = utc_now()
        connection.execute(
            """
            INSERT OR IGNORE INTO users
                (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
            VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
            """,
            (TEST_COMPANION_USERNAME, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now),
        )
        companion = connection.execute(
            "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
        ).fetchone()
        if not companion:
            connection.execute(
                """
                INSERT INTO users
                    (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
                VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
                """,
                (f"{TEST_COMPANION_USERNAME}_{uuid.uuid4().hex[:6]}", TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now),
            )
            companion = connection.execute(
                "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
            ).fetchone()
    companion_id = int(companion["id"])
    existing = connection.execute(
        """
        SELECT c.id FROM chats c
        JOIN chat_members viewer ON viewer.chat_id = c.id AND viewer.user_id = ?
        JOIN chat_members bot ON bot.chat_id = c.id AND bot.user_id = ?
        WHERE c.kind = 'direct'
          AND (SELECT COUNT(*) FROM chat_members WHERE chat_id = c.id) = 2
        LIMIT 1
        """,
        (user_id, companion_id),
    ).fetchone()
    if existing:
        return int(existing["id"])

    now = utc_now()
    chat_cursor = connection.execute(
        "INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES ('Личный диалог', 'direct', 'М', 'mint', ?)",
        (now,),
    )
    chat_id = int(chat_cursor.lastrowid)
    connection.executemany(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
        [(chat_id, user_id, "member", now), (chat_id, companion_id, "member", now)],
    )
    greeting = connection.execute(
        "INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (?, ?, ?, 'text', ?)",
        (chat_id, companion_id, TEST_COMPANION_GREETING, now),
    )
    connection.execute(
        "INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, 'reply', 'active', ?)",
        (user_id, chat_id, int(greeting.lastrowid), now),
    )
    return chat_id


def respond_as_test_companion(
    connection: sqlite3.Connection, chat_id: int, sender_id: int, message_id: int, body: str
) -> int | None:
    companion = connection.execute(
        """
        SELECT u.id FROM users u JOIN chat_members cm ON cm.user_id = u.id
        WHERE cm.chat_id = ? AND u.platform_user_id = ? LIMIT 1
        """,
        (chat_id, TEST_COMPANION_PLATFORM_ID),
    ).fetchone()
    if not companion or int(companion["id"]) == sender_id:
        return None
    read_at = utc_now()
    connection.execute("UPDATE messages SET read_at = ? WHERE id = ?", (read_at, message_id))
    reply_body = (
        "Прочитала вопрос. Сообщение дошло — отвечаю сразу, чтобы проверить диалог."
        if "?" in body
        else "Прочитала. Сообщение дошло — отвечаю сразу, чтобы проверить диалог."
    )
    reply = connection.execute(
        "INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)",
        (chat_id, int(companion["id"]), reply_body, message_id, read_at),
    )
    notify_chat_members(connection, chat_id, int(reply.lastrowid), int(companion["id"]), read_at)
    return int(reply.lastrowid)


def create_app(test_config: dict[str, object] | None = None) -> Flask:
    production_mode = env_flag("TAKT_PRODUCTION")
    bind_host = os.getenv("TAKT_HOST", "127.0.0.1")
    app = Flask(__name__, instance_relative_config=True)
    app.config.from_mapping(
        TESTING=False,
        DATABASE=os.getenv("TAKT_DATABASE", str(Path(app.instance_path) / "takt.sqlite3")),
        UPLOAD_FOLDER=os.getenv("TAKT_UPLOAD_FOLDER", str(Path(app.instance_path) / "uploads")),
        SECRET_KEY=os.getenv("TAKT_SECRET_KEY", DEFAULT_SECRET_KEY),
        DEMO_MODE=env_flag("TAKT_DEMO_MODE", not production_mode),
        MAX_CONTENT_LENGTH=16 * 1024 * 1024,
        SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=env_flag("TAKT_COOKIE_SECURE", production_mode),
        PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 30,
        PRODUCTION_MODE=production_mode,
        BIND_HOST=bind_host,
    )
    if test_config:
        app.config.update(test_config)
    exposed_host = str(app.config["BIND_HOST"]).strip().lower() not in {"127.0.0.1", "localhost", "::1"}
    if (app.config["PRODUCTION_MODE"] or exposed_host) and app.config["SECRET_KEY"] == DEFAULT_SECRET_KEY:
        raise RuntimeError("TAKT_SECRET_KEY must be set for production or a non-loopback TAKT_HOST")
    app.teardown_appcontext(close_db)
    init_database(app)

    @app.after_request
    def secure_response(response: Response) -> Response:
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    @app.get("/")
    @app.get("/messenger")
    def messenger() -> Response:
        response = make_response(render_template("messenger.html"))
        response.headers["Cache-Control"] = "no-store"
        response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=(self), payment=(), usb=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
            "form-action 'self'; script-src 'self'; style-src 'self'; font-src 'self'; "
            "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.get("/api/session")
    def api_session() -> Response:
        user_id = current_user_id()
        if user_id is None:
            return jsonify({"authenticated": False, "hosted_auth": False, "demo_available": bool(app.config["DEMO_MODE"])})
        connection = get_db()
        user = connection.execute("SELECT id, username, display_name, avatar FROM users WHERE id = ?", (user_id,)).fetchone()
        if not user:
            session.clear()
            return jsonify({"authenticated": False, "hosted_auth": False, "demo_available": bool(app.config["DEMO_MODE"])})
        reactivate_next_session_inbox(connection, user_id)
        connection.execute("UPDATE users SET last_seen = ? WHERE id = ?", (utc_now(), user_id))
        connection.commit()
        return jsonify({"authenticated": True, "hosted_auth": False, "demo_available": bool(app.config["DEMO_MODE"]), "csrf_token": session.get("csrf_token"), "user": serialize_user(user)})

    @app.post("/api/auth/register")
    def api_register() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        username = normalize_username(str(payload.get("username", "")))
        display_name, password = str(payload.get("display_name", "")).strip(), str(payload.get("password", ""))
        if not valid_username(username):
            return jsonify({"error": "Логин: 3–32 буквы, цифры или _"}), 400
        if not 2 <= len(display_name) <= 60:
            return jsonify({"error": "Укажите имя длиной от 2 до 60 символов"}), 400
        if len(password) < 8:
            return jsonify({"error": "Пароль должен содержать не меньше 8 символов"}), 400
        connection = get_db()
        try:
            cursor = connection.execute(
                "INSERT INTO users (username, display_name, avatar, password_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (username, display_name, avatar_for(display_name), generate_password_hash(password), utc_now(), utc_now()),
            )
            connection.commit()
        except sqlite3.IntegrityError:
            return jsonify({"error": "Этот логин уже занят"}), 409
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(cursor.lastrowid))}), 201

    @app.post("/api/auth/login")
    def api_login() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        username, password = normalize_username(str(payload.get("username", ""))), str(payload.get("password", ""))
        user = get_db().execute("SELECT id, password_hash FROM users WHERE username = ?", (username,)).fetchone()
        if not user or not user["password_hash"] or not check_password_hash(user["password_hash"], password):
            return jsonify({"error": "Неверный логин или пароль"}), 401
        reactivate_next_session_inbox(get_db(), int(user["id"]))
        get_db().commit()
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(user["id"]))})

    @app.post("/api/auth/demo")
    def api_demo() -> Response | tuple[Response, int]:
        if not app.config["DEMO_MODE"]:
            return jsonify({"error": "Демонстрационный вход отключён"}), 404
        connection = get_db()
        user = connection.execute("SELECT id FROM users WHERE username = 'alexey'").fetchone()
        if not user:
            return jsonify({"error": "Демонстрационный аккаунт недоступен"}), 404
        reactivate_next_session_inbox(connection, int(user["id"]))
        connection.commit()
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(user["id"]))})

    @app.post("/api/auth/logout")
    @login_required
    @csrf_required
    def api_logout() -> Response:
        session.clear()
        return jsonify({"ok": True})

    @app.get("/api/state")
    @login_required
    def api_state() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        ensure_test_companion(connection, user_id)
        reactivate_due_inbox(connection, user_id)
        connection.commit()
        user = connection.execute("SELECT id, username, display_name, avatar FROM users WHERE id = ?", (user_id,)).fetchone()
        chats = connection.execute(
            """
            SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted,
                   m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
                   m.sender_id AS last_sender_id, last_sender.display_name AS last_sender,
                   (SELECT id FROM messages WHERE chat_id = c.id AND sender_id = ? ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_message_id,
                   (SELECT read_at FROM messages WHERE chat_id = c.id AND sender_id = ? ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_read_at,
                   COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count,
                   COALESCE((
                       SELECT COUNT(*) FROM messages unread
                       WHERE unread.chat_id = c.id AND unread.sender_id != ?
                         AND unread.id > COALESCE((
                             SELECT state.last_read_message_id FROM chat_read_state state
                             WHERE state.user_id = ? AND state.chat_id = c.id
                         ), 0)
                   ), 0) AS unread_count
            FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
            LEFT JOIN messages m ON m.id = (SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)
            LEFT JOIN users last_sender ON last_sender.id = m.sender_id
            ORDER BY COALESCE(m.created_at, c.created_at) DESC, c.id DESC
            """, (user_id, user_id, user_id, user_id, user_id, user_id),
        ).fetchall()
        inbox = connection.execute(
            """
            SELECT i.id, i.chat_id, i.message_id, i.kind, i.status, i.remind_at, i.note,
                   c.id AS id_for_chat, c.title, c.kind AS chat_kind, c.avatar, c.accent, m.body, m.created_at
            FROM inbox_items i JOIN chats c ON c.id = i.chat_id LEFT JOIN messages m ON m.id = i.message_id
            WHERE i.user_id = ? AND i.status IN ('active', 'later')
            ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
            """, (user_id,),
        ).fetchall()
        serialized_inbox = []
        for item in inbox:
            data = dict(item)
            chat_row = connection.execute("SELECT * FROM chats WHERE id = ?", (item["chat_id"],)).fetchone()
            chat = chat_for_user(connection, chat_row, user_id)
            data["title"], data["avatar"] = chat["title"], chat["avatar"]
            serialized_inbox.append(data)
        return jsonify({"current_user": serialize_user(user), "chats": [chat_for_user(connection, row, user_id) for row in chats], "inbox": serialized_inbox})

    @app.get("/api/users")
    @login_required
    def api_users() -> Response:
        user_id, query = int(current_user_id()), request.args.get("q", "").strip()
        if not query:
            return jsonify({"users": []})
        rows = get_db().execute(
            "SELECT id, username, display_name, avatar FROM users WHERE id != ? ORDER BY display_name LIMIT 250",
            (user_id,),
        ).fetchall()
        needle = query.casefold().lstrip("@")
        matches = [row for row in rows if needle in row["username"].casefold() or needle in row["display_name"].casefold()]
        return jsonify({"users": [serialize_user(row) for row in matches[:12]]})

    @app.post("/api/chats")
    @login_required
    @csrf_required
    def api_create_chat() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        kind, raw_usernames = str(payload.get("kind", "direct")), payload.get("usernames", [])
        if isinstance(raw_usernames, str):
            raw_usernames = raw_usernames.split(",")
        usernames = sorted({normalize_username(str(value)) for value in raw_usernames if str(value).strip()})
        if kind not in {"direct", "group"}:
            return jsonify({"error": "Неизвестный тип чата"}), 400
        if (kind == "direct" and len(usernames) != 1) or (kind == "group" and not usernames):
            return jsonify({"error": "Выберите участников чата"}), 400
        placeholders = ",".join("?" for _ in usernames)
        rows = connection.execute(f"SELECT id, username, display_name, avatar FROM users WHERE username IN ({placeholders})", usernames).fetchall()
        if len(rows) != len(usernames) or any(row["id"] == user_id for row in rows):
            return jsonify({"error": "Один или несколько пользователей не найдены"}), 404
        if kind == "direct":
            other_id = int(rows[0]["id"])
            existing = connection.execute(
                """
                SELECT cm.chat_id FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
                WHERE c.kind = 'direct' AND cm.user_id IN (?, ?)
                GROUP BY cm.chat_id HAVING COUNT(*) = 2 AND COUNT(DISTINCT cm.user_id) = 2 LIMIT 1
                """, (user_id, other_id),
            ).fetchone()
            if existing:
                chat = connection.execute("SELECT * FROM chats WHERE id = ?", (existing["chat_id"],)).fetchone()
                return jsonify({"chat": chat_for_user(connection, chat, user_id), "existing": True})
            title, avatar = "Личный диалог", rows[0]["avatar"]
        else:
            title = str(payload.get("title", "")).strip()
            if not 2 <= len(title) <= 80:
                return jsonify({"error": "Название группы: от 2 до 80 символов"}), 400
            avatar = avatar_for(title)
        created_at = utc_now()
        cursor = connection.execute("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES (?, ?, ?, 'blue', ?)", (title, kind, avatar, created_at))
        chat_id = int(cursor.lastrowid)
        member_ids = [user_id, *[int(row["id"]) for row in rows]]
        connection.executemany(
            "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
            [(chat_id, member, "admin" if member == user_id else "member", created_at) for member in member_ids],
        )
        connection.commit()
        chat = connection.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
        return jsonify({"chat": chat_for_user(connection, chat, user_id), "existing": False}), 201

    @app.get("/api/chats/<int:chat_id>/messages")
    @login_required
    def api_messages(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        read_at = utc_now()
        connection.execute(
            "UPDATE messages SET read_at = COALESCE(read_at, ?) WHERE chat_id = ? AND sender_id != ? AND read_at IS NULL",
            (read_at, chat_id, user_id),
        )
        connection.execute(
            """
            INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
            SELECT ?, ?, COALESCE(MAX(id), 0), ? FROM messages WHERE chat_id = ?
            ON CONFLICT(user_id, chat_id) DO UPDATE SET
                last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
                updated_at = excluded.updated_at
            """,
            (user_id, chat_id, read_at, chat_id),
        )
        connection.commit()
        chat = connection.execute("SELECT id, title, kind, avatar, accent, muted FROM chats WHERE id = ?", (chat_id,)).fetchone()
        rows = connection.execute(message_select("m.chat_id = ?") + " ORDER BY m.created_at, m.id LIMIT 500", (chat_id,)).fetchall()
        return jsonify({"chat": chat_for_user(connection, chat, user_id), "messages": [serialize_message(row, user_id) for row in rows]})

    @app.post("/api/chats/<int:chat_id>/messages")
    @login_required
    @csrf_required
    def api_send_message(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        payload, created_at = request.get_json(silent=True) or {}, utc_now()
        body = str(payload.get("body", "")).strip()
        if not body:
            return jsonify({"error": "Сообщение не может быть пустым"}), 400
        if len(body) > 4000:
            return jsonify({"error": "Сообщение длиннее 4000 символов"}), 400
        reply_to_id = payload.get("reply_to_id") if isinstance(payload.get("reply_to_id"), int) else None
        if reply_to_id is not None:
            reply = connection.execute("SELECT chat_id FROM messages WHERE id = ?", (reply_to_id,)).fetchone()
            if not reply or int(reply["chat_id"]) != chat_id:
                return jsonify({"error": "Исходное сообщение не найдено в этом чате"}), 400
        cursor = connection.execute(
            "INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)",
            (chat_id, user_id, body, reply_to_id, created_at),
        )
        companion_reply_id = respond_as_test_companion(connection, chat_id, user_id, int(cursor.lastrowid), body)
        if companion_reply_id is None:
            notify_chat_members(connection, chat_id, int(cursor.lastrowid), user_id, created_at)
        connection.commit()
        row = connection.execute(message_select("m.id = ?"), (cursor.lastrowid,)).fetchone()
        reply_row = (
            connection.execute(message_select("m.id = ?"), (companion_reply_id,)).fetchone()
            if companion_reply_id is not None else None
        )
        return jsonify({
            "message": serialize_message(row, user_id),
            "reply": serialize_message(reply_row, user_id) if reply_row else None,
        }), 201

    @app.post("/api/chats/<int:chat_id>/attachments")
    @login_required
    @csrf_required
    def api_upload_attachment(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        upload = request.files.get("file")
        if not upload or not upload.filename:
            return jsonify({"error": "Выберите файл"}), 400
        content_type = (upload.mimetype or "application/octet-stream").lower()
        if content_type not in ALLOWED_UPLOAD_TYPES:
            return jsonify({"error": "Этот формат файла не поддерживается"}), 415
        safe_name = secure_filename(upload.filename) or "attachment"
        storage_key = f"{uuid.uuid4().hex}{Path(safe_name).suffix.lower()[:12]}"
        target = Path(str(current_app.config["UPLOAD_FOLDER"])) / storage_key
        upload.save(target)
        attachment_kind = "voice" if request.form.get("kind") == "voice" or content_type.startswith("audio/") else "file"
        created_at = utc_now()
        attachment_cursor = connection.execute(
            "INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (chat_id, user_id, storage_key, upload.filename[:240], content_type, target.stat().st_size, attachment_kind, created_at),
        )
        cursor = connection.execute(
            "INSERT INTO messages (chat_id, sender_id, body, kind, attachment_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (chat_id, user_id, "Голосовое сообщение" if attachment_kind == "voice" else upload.filename[:240], "voice" if attachment_kind == "voice" else "text", int(attachment_cursor.lastrowid), created_at),
        )
        if respond_as_test_companion(connection, chat_id, user_id, int(cursor.lastrowid), "вложение") is None:
            notify_chat_members(connection, chat_id, int(cursor.lastrowid), user_id, created_at)
        connection.commit()
        row = connection.execute(message_select("m.id = ?"), (cursor.lastrowid,)).fetchone()
        return jsonify({"message": serialize_message(row, user_id)}), 201

    @app.get("/api/attachments/<int:attachment_id>")
    @login_required
    def api_attachment(attachment_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        row = connection.execute(
            "SELECT a.* FROM attachments a JOIN chat_members cm ON cm.chat_id = a.chat_id WHERE a.id = ? AND cm.user_id = ?",
            (attachment_id, user_id),
        ).fetchone()
        if not row:
            return jsonify({"error": "Файл не найден"}), 404
        path = Path(str(current_app.config["UPLOAD_FOLDER"])) / row["storage_key"]
        if not path.is_file():
            return jsonify({"error": "Файл недоступен"}), 404
        return send_file(path, mimetype=row["content_type"], as_attachment=row["kind"] == "file", download_name=row["original_name"], conditional=True)

    @app.patch("/api/inbox/<int:item_id>")
    @login_required
    @csrf_required
    def api_update_inbox(item_id: int) -> Response | tuple[Response, int]:
        user_id, payload = int(current_user_id()), request.get_json(silent=True) or {}
        status = payload.get("status")
        if status not in {"active", "later", "done"}:
            return jsonify({"error": "Неизвестный статус"}), 400
        remind_at = normalize_reminder(payload.get("remind_at")) if status == "later" else None
        if status == "later" and remind_at is None:
            return jsonify({"error": "Выберите корректное время напоминания"}), 400
        connection = get_db()
        current_item = connection.execute(
            "SELECT id, chat_id, note FROM inbox_items WHERE id = ? AND user_id = ?",
            (item_id, user_id),
        ).fetchone()
        if not current_item:
            return jsonify({"error": "Элемент входящих не найден"}), 404
        note = str(payload.get("note", "")).strip()[:500]
        if status == "active":
            active_item = connection.execute(
                "SELECT id, note FROM inbox_items WHERE user_id = ? AND chat_id = ? AND status = 'active' AND id != ? LIMIT 1",
                (user_id, int(current_item["chat_id"]), item_id),
            ).fetchone()
            if active_item:
                merged_note = note or str(current_item["note"] or "") or str(active_item["note"] or "")
                connection.execute("UPDATE inbox_items SET note = ? WHERE id = ?", (merged_note, int(active_item["id"])))
                connection.execute("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE id = ?", (item_id,))
                connection.commit()
                return jsonify({"ok": True, "id": int(active_item["id"]), "status": "active", "remind_at": None})
        cursor = connection.execute(
            "UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = ?",
            (status, note, remind_at, item_id, user_id),
        )
        connection.commit()
        if not cursor.rowcount:
            return jsonify({"error": "Элемент входящих не найден"}), 404
        return jsonify({"ok": True, "id": item_id, "status": status, "remind_at": remind_at})

    @app.get("/api/search")
    @login_required
    def api_search() -> Response:
        user_id, query, connection = int(current_user_id()), request.args.get("q", "").strip(), get_db()
        if len(query) < 2:
            return jsonify({"query": query, "results": []})
        tokens = [token for token in query.replace("?", "").split() if len(token) > 2][:4]
        needle = tokens[-1] if tokens else query
        rows = connection.execute(
            message_select("m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ?) AND lower(m.body) LIKE lower(?)") + " ORDER BY m.created_at DESC, m.id DESC LIMIT 30",
            (user_id, f"%{needle}%"),
        ).fetchall()
        results = []
        for row in rows:
            chat = connection.execute("SELECT * FROM chats WHERE id = ?", (row["chat_id"],)).fetchone()
            results.append(serialize_message(row, user_id) | {"chat_title": chat_for_user(connection, chat, user_id)["title"]})
        return jsonify({"query": query, "results": results})

    @app.errorhandler(413)
    def too_large(_: Exception) -> tuple[Response, int]:
        return jsonify({"error": "Файл больше 16 МБ"}), 413

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host=str(app.config["BIND_HOST"]), port=int(os.getenv("PORT", "6768")), debug=False)
