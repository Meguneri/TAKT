"""Mutations of existing messages, personal reminders and synchronized drafts."""
from __future__ import annotations

import re
from datetime import UTC, datetime

from flask import Flask, Response, jsonify, request

from takt_chat_access import blocked_response, feed_write_response, membership_write_denial, write_denial
from takt_message_content import MESSAGE_TEXT_MAX_CHARACTERS, provider_media_from_body
from takt_message_rows import message_select, pinned_messages_for_chat, reply_error, serialize_message


def _accessible_message(connection, message_id, user_id, *, include_body=False):
    # Read visibility and the message from the same snapshot, without moving
    # large message bodies through Python for pins, reactions or reminders.
    body = ", m.body" if include_body else ""
    return connection.execute(
        f"""SELECT m.chat_id, m.sender_id, m.deleted_at, member.role, member.events_after{body}
            FROM messages m JOIN chat_members member ON member.chat_id=m.chat_id
            WHERE m.id=? AND member.user_id=? AND m.id>member.history_after AND member.trashed_at IS NULL AND member.removed_at IS NULL""",
        (message_id, user_id),
    ).fetchone()


def register_message_actions(
    app: Flask, *, login_required, csrf_required, current_user_id, get_db, utc_now, session_credentials_revoked,
    emit_chat_event, emit_draft_event, enqueue_reaction_notification, start_push_queue, normalize_reminder,
) -> None:
    @app.patch("/api/inbox/<int:item_id>")
    @login_required
    @csrf_required
    def api_update_inbox(item_id: int) -> Response | tuple[Response, int]:
        user_id, payload = int(current_user_id()), request.get_json(silent=True) or {}
        status = payload.get("status") if isinstance(payload, dict) else None
        if status not in ("active", "later", "done"):
            return jsonify({"error": "Неизвестный статус"}), 400
        conditional = "expected_status" in payload or "expected_message_id" in payload
        expected = payload.get("expected_message_id")
        if conditional and (
            status != "done" or payload.get("expected_status") != "active"
            or (expected is not None and (type(expected) is not int or not 0 < expected < 2**63))
        ):
            return jsonify({"error": "Некорректное условие для входящих"}), 400
        remind_at = normalize_reminder(payload.get("remind_at")) if status == "later" else None
        if status == "later" and remind_at is None:
            return jsonify({"error": "Выберите корректное время напоминания"}), 400
        connection = get_db()
        note = str(payload.get("note", "")).strip()[:500]
        if conditional:
            # New messages can reuse an active card. Bind the write to the
            # confirmed snapshot, including cards without a source message.
            cursor = connection.execute(
                """UPDATE inbox_items SET status='done', note='', remind_at=NULL
                   WHERE id=? AND user_id=? AND status='active' AND (? OR message_id IS ?)""",
                (item_id, user_id, "expected_message_id" not in payload, expected),
            )
        elif status == "active":
            # Older clients send an empty note on Restore. Preserve the note
            # and the source instead of folding them into an unrelated alert.
            cursor = connection.execute(
                """UPDATE inbox_items SET kind = CASE WHEN status='active' THEN kind ELSE 'reminder' END,
                          status='active', note=COALESCE(NULLIF(?, ''), note), remind_at=NULL
                   WHERE id=? AND user_id=?""", (note, item_id, user_id),
            )
        else:
            cursor = connection.execute(
                "UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = ?",
                (status, note, remind_at, item_id, user_id),
            )
        current = None
        if conditional and not cursor.rowcount:
            current = connection.execute(
                "SELECT status FROM inbox_items WHERE id=? AND user_id=?", (item_id, user_id),
            ).fetchone()
        connection.commit()
        if not cursor.rowcount and not current:
            return jsonify({"error": "Элемент входящих не найден"}), 404
        if current and current["status"] != "done":
            return jsonify({"error": "Статус напоминания изменился", "code": "INBOX_STATUS_CHANGED",
                            "id": item_id, "status": current["status"]}), 409
        return jsonify({"ok": True, "id": item_id, "status": status, "remind_at": remind_at})

    @app.patch("/api/messages/<int:message_id>")
    @login_required
    @csrf_required
    def api_edit_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        body = str((request.get_json(silent=True) or {}).get("body", "")).strip()
        connection.execute("BEGIN IMMEDIATE")
        current = _accessible_message(connection, message_id, user_id, include_body=True)
        if current and (denied := membership_write_denial(current)):
            return denied
        if not current or int(current["sender_id"]) != user_id:
            return jsonify({"error": "Сообщение не найдено"}), 404
        if current["deleted_at"]:
            return jsonify({"error": "Удалённое сообщение нельзя изменить"}), 409
        if provider_media_from_body(str(current["body"] or "")):
            return jsonify({"error": "GIF и стикеры нельзя изменить как текст"}), 409
        if not 1 <= len(body) <= MESSAGE_TEXT_MAX_CHARACTERS:
            return jsonify({"error": "Текст должен содержать от 1 до 12000 символов"}), 400
        connection.execute("UPDATE messages SET body = ?, edited_at = ? WHERE id = ?", (body, utc_now(), message_id))
        emit_chat_event(connection, int(current["chat_id"]), "chat", {"action": "message-edited", "message_id": message_id})
        connection.commit()
        row = connection.execute(message_select("m.id = ?"), (user_id, message_id)).fetchone()
        if not row:
            return jsonify({"error": "Сообщение не найдено"}), 404
        return jsonify({"message": serialize_message(row, user_id)})

    @app.route("/api/messages/<int:message_id>/pin", methods=["PUT", "DELETE"])
    @login_required
    @csrf_required
    def api_pin_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        message = _accessible_message(connection, message_id, user_id)
        if message and (denied := membership_write_denial(message)):
            return denied
        if not message:
            return jsonify({"error": "Сообщение не найдено"}), 404
        if readonly := feed_write_response(connection, int(message["chat_id"])):
            return readonly
        if blocked := blocked_response(connection, int(message["chat_id"]), user_id):
            return blocked
        if message["deleted_at"]:
            return jsonify({"error": "Удалённое сообщение нельзя закрепить"}), 409
        chat_id = int(message["chat_id"])
        if request.method == "PUT":
            # Check capacity in the write itself. Two simultaneous pins must
            # not exceed the cap; replaying an existing pin still succeeds.
            changed = connection.execute(
                """INSERT OR IGNORE INTO chat_pinned_messages (chat_id, message_id, pinned_by, pinned_at)
                   SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM chat_pinned_messages WHERE chat_id=?) < 50""",
                (chat_id, message_id, user_id, utc_now(), chat_id),
            ).rowcount
            if not changed and not connection.execute(
                "SELECT 1 FROM chat_pinned_messages WHERE chat_id=? AND message_id=?", (chat_id, message_id),
            ).fetchone():
                connection.rollback()
                return jsonify({"error": "В чате уже закреплено максимальное число сообщений"}), 409
            action = "message-pinned"
        else:
            changed = connection.execute(
                "DELETE FROM chat_pinned_messages WHERE chat_id = ? AND message_id = ?", (chat_id, message_id),
            ).rowcount
            action = "message-unpinned"
        if changed:
            emit_chat_event(connection, chat_id, "chat", {"action": action, "message_id": message_id})
        connection.commit()
        return jsonify({
            "ok": True,
            "pinned": request.method == "PUT",
            "pinned_messages": pinned_messages_for_chat(connection, chat_id, user_id),
        })

    # Resolve the private copy on demand. Never include a saved flag or a
    # private message ID in a shared chat event, search result or push.
    # An edited private copy is a personal note. Never erase it from the source menu.
    def saved_copies(connection, user_id, message_id):
        return connection.execute(
            """SELECT copy.id, copy.chat_id FROM chats saved
               JOIN chat_members member ON member.chat_id=saved.id AND member.user_id=saved.saved_owner_id
               JOIN messages copy ON copy.chat_id=saved.id AND copy.sender_id=saved.saved_owner_id
               WHERE saved.saved_owner_id=? AND member.removed_at IS NULL AND member.trashed_at IS NULL
                 AND copy.forwarded_from_id=? AND copy.deleted_at IS NULL AND copy.edited_at IS NULL
               ORDER BY copy.id DESC""", (user_id, message_id),
        )

    @app.get("/api/messages/<int:message_id>/saved")
    @login_required
    def saved_message_status(message_id: int) -> Response:
        row = saved_copies(get_db(), int(current_user_id()), message_id).fetchone()
        response = jsonify({"copy_id": row["id"] if row else None})
        response.headers["Cache-Control"] = "private, no-store"
        return response

    def soft_delete_message(connection, chat_id, message_id, deleted_at):
        connection.execute("UPDATE messages SET body = '', transcript = '', deleted_at = ?, edited_at = NULL WHERE id = ?", (deleted_at, message_id))
        connection.execute("DELETE FROM chat_pinned_messages WHERE message_id = ?", (message_id,))
        connection.execute("DELETE FROM message_reactions WHERE message_id = ?", (message_id,))
        connection.execute("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?", (message_id,))
        emit_chat_event(connection, chat_id, "chat", {"action": "message-deleted", "message_id": message_id})

    @app.delete("/api/messages/<int:message_id>/saved")
    @login_required
    @csrf_required
    def unsave_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        copies = saved_copies(connection, user_id, message_id).fetchall()
        # A delayed remove must never undo a subsequent save on another device.
        if copies and copies[0]["id"] != request.args.get("copy_id", type=int):
            connection.rollback()
            return jsonify({"error": "Избранное изменилось. Откройте меню ещё раз.", "copy_id": copies[0]["id"]}), 409
        # Old versions allowed repeated saves. Only clear those private copies
        # on an explicit removal, never while migrating or reading.
        now = utc_now()
        for copy in copies:
            soft_delete_message(connection, int(copy["chat_id"]), int(copy["id"]), now)
        connection.commit()
        return jsonify({"copy_id": None})

    @app.delete("/api/messages/<int:message_id>")
    @login_required
    @csrf_required
    def api_delete_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        current = _accessible_message(connection, message_id, user_id)
        if current and (denied := membership_write_denial(current)):
            return denied
        if not current or int(current["sender_id"]) != user_id:
            return jsonify({"error": "Сообщение не найдено"}), 404
        if not current["deleted_at"]:
            soft_delete_message(connection, int(current["chat_id"]), message_id, utc_now())
            connection.commit()
        return jsonify({"ok": True, "id": message_id})

    @app.post("/api/messages/<int:message_id>/reports")
    @login_required
    @csrf_required
    def api_report_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        connection.execute("BEGIN IMMEDIATE")
        message = connection.execute(
            """
            SELECT messages.id, messages.chat_id, messages.sender_id, messages.body,
                   messages.kind, messages.deleted_at
            FROM messages JOIN chat_members membership ON membership.chat_id = messages.chat_id
            WHERE messages.id = ? AND membership.user_id = ? AND messages.id>membership.history_after
              AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
            """,
            (message_id, user_id),
        ).fetchone()
        if not message or message["deleted_at"]:
            return jsonify({"error": "Сообщение не найдено"}), 404
        if int(message["sender_id"]) == user_id or message["kind"] == "system":
            return jsonify({"error": "На это сообщение нельзя пожаловаться"}), 409
        reason = str(payload.get("reason", "")).strip().lower()
        details = str(payload.get("details", "")).strip()
        if reason not in {"spam", "scam", "harassment", "other"}:
            return jsonify({"error": "Выберите причину жалобы"}), 400
        if len(details) > 500:
            return jsonify({"error": "Комментарий должен быть не длиннее 500 символов"}), 400
        existing = connection.execute(
            "SELECT id FROM abuse_reports WHERE reporter_id = ? AND message_id = ? AND status = 'open'",
            (user_id, message_id),
        ).fetchone()
        if existing:
            return jsonify({"ok": True, "report_id": int(existing["id"]), "status": "open", "duplicate": True})
        excerpt = re.sub(r"\s+", " ", str(message["body"] or "")).strip()[:500]
        cursor = connection.execute(
            """
            INSERT INTO abuse_reports
              (reporter_id, chat_id, message_id, subject_user_id, message_excerpt,
               reason, details, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
            """,
            (user_id, int(message["chat_id"]), message_id, int(message["sender_id"]), excerpt, reason, details, utc_now()),
        )
        connection.execute("INSERT INTO moderation_audit(report_id, actor_id, action, created_at) VALUES (?, ?, 'submitted', ?)",
                           (cursor.lastrowid, user_id, utc_now()))
        connection.commit()
        return jsonify({"ok": True, "report_id": int(cursor.lastrowid), "status": "open", "duplicate": False}), 201

    @app.put("/api/messages/<int:message_id>/reactions")
    @login_required
    @csrf_required
    def api_toggle_reaction(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        connection.execute("BEGIN IMMEDIATE")
        message = _accessible_message(connection, message_id, user_id)
        if message and (denied := membership_write_denial(message)):
            return denied
        if not message or message["deleted_at"]:
            return jsonify({"error": "Сообщение не найдено"}), 404
        if blocked := blocked_response(connection, int(message["chat_id"]), user_id):
            return blocked
        emoji = str(payload.get("emoji", ""))
        if emoji not in {"❤️", "👎", "👍", "🌚", "🔥", "🥰", "👏", "😂", "😮", "😢", "🙏", "🎯", "🙌", "🤝", "🗑️"}:
            return jsonify({"error": "Эта реакция недоступна"}), 400
        existing = connection.execute(
            "SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?",
            (message_id, user_id, emoji),
        ).fetchone()
        desired = bool(payload["active"]) if isinstance(payload.get("active"), bool) else not bool(existing)
        if existing and not desired:
            connection.execute("DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?", (message_id, user_id, emoji))
        elif not existing and desired:
            inserted = connection.execute(
                "INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)",
                (message_id, user_id, emoji, datetime.now(UTC).isoformat(timespec='microseconds')),
            )
            if inserted.rowcount:
                enqueue_reaction_notification(connection, app.config, message_id, user_id, emoji)
        emit_chat_event(connection, int(message["chat_id"]), "chat", {"action": "reaction", "message_id": message_id})
        connection.commit()
        start_push_queue(app.config, wake=True)
        row = connection.execute(message_select("m.id = ?"), (user_id, message_id)).fetchone()
        if not row:
            return jsonify({"error": "Сообщение не найдено"}), 404
        return jsonify({"message": serialize_message(row, user_id)})

    @app.post("/api/messages/<int:message_id>/later")
    @login_required
    @csrf_required
    def api_postpone_message(message_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        connection.execute("BEGIN IMMEDIATE")
        message = _accessible_message(connection, message_id, user_id)
        if not message or message["deleted_at"]:
            return jsonify({"error": "Сообщение не найдено"}), 404
        remind_at = normalize_reminder(payload.get("remind_at"))
        if not remind_at:
            return jsonify({"error": "Выберите корректное время напоминания"}), 400
        note = str(payload.get("note", "")).strip()[:500]
        existing = connection.execute(
            """SELECT id FROM inbox_items WHERE user_id=? AND chat_id=? AND message_id=?
               AND status IN ('active','later') ORDER BY id DESC LIMIT 1""",
            (user_id, int(message["chat_id"]), message_id),
        ).fetchone()
        if existing:
            connection.execute(
                "UPDATE inbox_items SET status = 'later', remind_at = ?, note = ? WHERE id = ?",
                (remind_at, note, int(existing["id"])),
            )
            item_id, status_code = int(existing["id"]), 200
        else:
            cursor = connection.execute(
                "INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, remind_at, note, created_at) VALUES (?, ?, ?, 'reply', 'later', ?, ?, ?)",
                (user_id, int(message["chat_id"]), message_id, remind_at, note, utc_now()),
            )
            item_id, status_code = int(cursor.lastrowid), 201
        connection.commit()
        return jsonify({"ok": True, "id": item_id, "status": "later", "remind_at": remind_at}), status_code

    @app.put("/api/chats/<int:chat_id>/draft")
    @login_required
    @csrf_required
    def api_save_draft(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if denied := write_denial(connection, chat_id, user_id):
            return denied
        if readonly := feed_write_response(connection, chat_id):
            return readonly
        payload = request.get_json(silent=True) or {}
        body = str(payload.get("body", ""))
        if len(body) > MESSAGE_TEXT_MAX_CHARACTERS:
            return jsonify({"error": "Черновик длиннее 12000 символов"}), 400
        # Parsing a delayed request body must not let an already retired
        # account/session recreate private drafts or publish late draft events.
        connection.execute("BEGIN IMMEDIATE")
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        if denied := write_denial(connection, chat_id, user_id):
            connection.rollback()
            return denied
        if readonly := feed_write_response(connection, chat_id):
            connection.rollback()
            return readonly
        reply_to_id = payload.get("reply_to_id") if isinstance(payload.get("reply_to_id"), int) else None
        reply_quote = str(payload.get("reply_quote") or "")
        if error := reply_error(connection, chat_id, reply_to_id or None, reply_quote, user_id=user_id,
                                missing="Исходное сообщение не найдено"):
            connection.rollback()
            return jsonify({"error": error}), 400
        if not body.strip() and not reply_to_id:
            connection.execute("DELETE FROM drafts WHERE user_id = ? AND chat_id = ?", (user_id, chat_id))
            event_cursor = emit_draft_event(connection, user_id, chat_id)
            connection.commit()
            return jsonify({"ok": True, "deleted": True, "event_cursor": event_cursor})
        updated_at = utc_now()
        connection.execute(
            """
            INSERT INTO drafts (user_id, chat_id, body, reply_to_id, reply_quote, updated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, chat_id) DO UPDATE SET body = excluded.body,
                reply_to_id = excluded.reply_to_id, reply_quote = excluded.reply_quote, updated_at = excluded.updated_at
            """,
            (user_id, chat_id, body, reply_to_id, reply_quote, updated_at),
        )
        event_cursor = emit_draft_event(connection, user_id, chat_id, body, reply_to_id, reply_quote)
        connection.commit()
        return jsonify({"ok": True, "chat_id": chat_id, "updated_at": updated_at, "event_cursor": event_cursor})

    @app.delete("/api/chats/<int:chat_id>/draft")
    @login_required
    @csrf_required
    def api_delete_draft(chat_id: int) -> Response | tuple[Response, int]:
        connection = get_db()
        user_id = int(current_user_id())
        connection.execute("BEGIN IMMEDIATE")
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        if denied := write_denial(connection, chat_id, user_id, allow_restricted=True):
            connection.rollback()
            return denied
        connection.execute("DELETE FROM drafts WHERE user_id = ? AND chat_id = ?", (user_id, chat_id))
        event_cursor = emit_draft_event(connection, user_id, chat_id)
        connection.commit()
        return jsonify({"ok": True, "event_cursor": event_cursor})
