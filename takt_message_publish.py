"""Message publication. The writer lock spans authorization through outbox insertion."""
from __future__ import annotations

import sqlite3

from flask import Flask, Response, jsonify, request

import takt_hero_packs
from takt_chat_access import blocked_response, feed_write_response, write_denial
from takt_message_content import MESSAGE_TEXT_MAX_CHARACTERS, provider_media_body
from takt_message_rows import message_select, reply_error, serialize_message


def _denial(connection, chat_id, user_id, missing="Диалог не найден"):
    if denied := write_denial(connection, chat_id, user_id, missing):
        return denied
    return feed_write_response(connection, chat_id) or blocked_response(connection, chat_id, user_id)


def _duplicate(connection, user_id, client_id, *, forward=False):
    if not client_id:
        return None
    # Usually no row exists. Probe just the unique index on the hot path.
    stored = connection.execute(
        "SELECT id FROM messages WHERE sender_id=? AND client_id=?", (user_id, client_id),
    ).fetchone()
    if not stored:
        return None
    row = connection.execute(message_select("m.id=?"), (user_id, stored["id"])).fetchone()
    connection.rollback()
    if not row:
        return jsonify({"error": "Сообщение не найдено"}), 404
    result = {"message": serialize_message(row, user_id), "duplicate": True}
    if not forward:
        result["reply"] = None
    return jsonify(result)


def register_message_publication(
    app: Flask, *, login_required, csrf_required, get_db, current_user_id, session_credentials_revoked,
    utc_now, respond_as_test_companion, notify_chat_members, enqueue_message_push, schedule_push_for_message,
) -> None:
    def authorize_message_publication(connection: sqlite3.Connection, chat_id: int, user_id: int,
                                      missing_message: str = "Диалог не найден") -> Response | tuple[Response, int] | None:
        # Parse/validate the request before taking the writer lock, then keep
        # authorization, deduplication, message and notification in one commit.
        # An already-started request must not outlive revoked access.
        connection.execute("BEGIN IMMEDIATE")
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        denied = _denial(connection, chat_id, user_id, missing_message)
        if denied:
            connection.rollback()
        return denied

    def finish_publication(connection, chat_id, user_id, message_id, created_at, *, companion_id=None, forward=False):
        # Clients retry by client_id. Write notification rows exactly once,
        # commit them with the message, then wake the background worker.
        if companion_id is None:
            notify_chat_members(connection, chat_id, message_id, user_id, created_at)
            enqueue_message_push(connection, app.config, message_id)
        connection.commit()
        if companion_id is None:
            schedule_push_for_message(app.config, chat_id, message_id, user_id)
            row = connection.execute(message_select("m.id=?"), (user_id, message_id)).fetchone()
            if not row:
                return jsonify({"error": "Сообщение не найдено"}), 404
            reply = None
        else:
            rows = connection.execute(message_select("m.id IN (?,?)"), (user_id, message_id, companion_id))
            messages = {row["id"]: row for row in rows}
            row, reply = messages.get(message_id), messages.get(companion_id)
            if not row:
                return jsonify({"error": "Сообщение не найдено"}), 404
        result = {"message": serialize_message(row, user_id), "duplicate": False}
        if not forward:
            result["reply"] = serialize_message(reply, user_id) if reply else None
        return jsonify(result), 201

    def publish_text(connection, chat_id, user_id, body, client_id, *, reply_to_id=None, reply_quote="", media=False):
        if denied := authorize_message_publication(connection, chat_id, user_id):
            return denied
        if duplicate := _duplicate(connection, user_id, client_id):
            return duplicate
        if error := reply_error(connection, chat_id, reply_to_id, reply_quote, user_id=user_id,
                                missing="Исходное сообщение не найдено в этом чате"):
            connection.rollback()
            return jsonify({"error": error}), 400
        # BEGIN IMMEDIATE excludes other writers between the idempotency
        # probe and INSERT. Never interpret a failed insert as a previous ID.
        created_at = utc_now()
        cursor = connection.execute(
            "INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?, ?, ?)",
            (chat_id, user_id, body, reply_to_id, reply_quote, client_id, created_at),
        )
        message_id = int(cursor.lastrowid)
        companion_id = respond_as_test_companion(connection, chat_id, user_id, message_id, "GIF" if media else body)
        return finish_publication(connection, chat_id, user_id, message_id, created_at, companion_id=companion_id)

    @app.post("/api/chats/<int:chat_id>/messages")
    @login_required
    @csrf_required
    def api_send_message(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        # Preserve the existing API error precedence; publication repeats these
        # checks under its writer lock after the request body has been parsed.
        if denied := _denial(connection, chat_id, user_id):
            return denied
        payload = request.get_json(silent=True) or {}
        body = str(payload.get("body", "")).strip()
        if not body and not isinstance(payload.get("reply_to_id"), int):
            return jsonify({"error": "Сообщение не может быть пустым"}), 400
        if len(body) > MESSAGE_TEXT_MAX_CHARACTERS:
            return jsonify({"error": "Сообщение длиннее 12000 символов"}), 400
        client_id = str(payload.get("client_id", "")).strip()[:80] or None
        reply_to_id = payload.get("reply_to_id") if isinstance(payload.get("reply_to_id"), int) else None
        reply_quote = str(payload.get("reply_quote") or "")
        return publish_text(connection, chat_id, user_id, body, client_id,
                            reply_to_id=reply_to_id, reply_quote=reply_quote)

    @app.post("/api/messages/<int:message_id>/forward")
    @login_required
    @csrf_required
    def api_forward_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        target_chat_id = payload.get("chat_id") if isinstance(payload.get("chat_id"), int) else 0
        client_id = str(payload.get("client_id", "")).strip()[:80] or None
        if denied := authorize_message_publication(connection, target_chat_id, user_id, "Чат для пересылки не найден"):
            return denied
        source = connection.execute(
            """
            SELECT m.body, m.kind, m.attachment_id, m.transcript FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id
            WHERE m.id = ? AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
              AND m.deleted_at IS NULL AND m.kind != 'system' AND m.id>cm.history_after
            """,
            (message_id, user_id),
        ).fetchone()
        if not source:
            connection.rollback()
            return jsonify({"error": "Сообщение для пересылки не найдено"}), 404
        if duplicate := _duplicate(connection, user_id, client_id, forward=True):
            return duplicate
        # Both the shortcut and explicit forwarding to one's own Saved chat
        # share this writer lock, even across devices with distinct client IDs.
        previous = connection.execute(
            """SELECT copy.id FROM chats saved JOIN messages copy ON copy.chat_id=saved.id
               WHERE saved.id=? AND saved.saved_owner_id=? AND copy.sender_id=?
                 AND copy.forwarded_from_id=? AND copy.deleted_at IS NULL AND copy.edited_at IS NULL
               ORDER BY copy.id DESC LIMIT 1""",
            (target_chat_id, user_id, user_id, message_id),
        ).fetchone()
        if previous:
            row = connection.execute(message_select("m.id=?"), (user_id, previous["id"])).fetchone()
            connection.rollback()
            return jsonify({"message": serialize_message(row, user_id), "duplicate": True})
        created_at = utc_now()
        cursor = connection.execute(
            """
            INSERT INTO messages
              (chat_id, sender_id, body, kind, forwarded_from_id, attachment_id, transcript, client_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (target_chat_id, user_id, source["body"], source["kind"], message_id, source["attachment_id"], source["transcript"], client_id, created_at),
        )
        forwarded_id = int(cursor.lastrowid)
        connection.execute(
            """
            INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position)
            SELECT ?, attachment_id, position FROM message_attachments WHERE message_id = ?
            """,
            (forwarded_id, message_id),
        )
        return finish_publication(connection, target_chat_id, user_id, forwarded_id, created_at, forward=True)

    @app.post("/api/chats/<int:chat_id>/media")
    @login_required
    @csrf_required
    def api_send_provider_media(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if denied := _denial(connection, chat_id, user_id):
            return denied
        payload = request.get_json(silent=True) or {}
        if payload.get("provider") not in ("giphy", "takt"):
            return jsonify({"error": "Неизвестный каталог медиа"}), 400
        if payload.get("provider") == "takt":
            provider_id = str(payload.get("provider_id", ""))
            media_body = (takt_hero_packs.STICKER_PREFIX + provider_id
                          if payload.get("kind") == "sticker" and takt_hero_packs.sticker_media(provider_id) else None)
        else:
            media_body = provider_media_body(
                str(payload.get("kind", "")),
                str(payload.get("provider_id", "")),
                str(payload.get("url", "")),
                payload.get("preview_url"),
                payload.get("title", ""),
                payload.get("width"),
                payload.get("height"),
            )
        if media_body is None:
            return jsonify({"error": "Некорректная ссылка на GIF или стикер"}), 400
        client_id = str(payload.get("client_id", "")).strip()[:80] or None
        return publish_text(connection, chat_id, user_id, media_body, client_id, media=True)
