import hmac

from flask import Flask, Response, current_app, jsonify, request, session

from takt_hero_packs import STICKER_SQL

MAX_MESSAGE_ID = 2**53 - 1


def conversation_response(payload: dict) -> Response:
    """Keep chat text in UTF-8, escaping only isolated surrogates from legacy JSON."""
    data = current_app.json.dumps(payload, ensure_ascii=False, sort_keys=False, separators=(",", ":"))
    return current_app.response_class(
        data.encode("utf-8", errors="backslashreplace"), mimetype="application/json",
        headers={"Cache-Control": "private, no-store"},
    )


def register_conversation_reads(
    app: Flask, *, login_required, current_user_id, get_db, require_membership,
    request_device_id, utc_now, record_delivery_latency_batch, emit_chat_event,
    schedule_notification_read_sync, message_select, message_links, serialize_message,
    chat_for_user, pinned_messages_for_chat,
) -> None:
    @app.get("/api/chats/<int:chat_id>/shared")
    @login_required
    def api_shared(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        kind = request.args.get("kind", "media")
        try:
            before = int(request.args.get("before", "0"))
            limit = int(request.args.get("limit", "30"))
            if not 0 <= before <= MAX_MESSAGE_ID or not 1 <= limit <= 50 or kind not in ("media", "photos", "videos", "gifs", "stickers", "files", "links"):
                raise ValueError
        except ValueError:
            return jsonify({"error": "Некорректные параметры раздела"}), 400
        if kind == "links":
            category = "(m.body LIKE '%.%' OR lower(m.body) LIKE '%http://%' OR lower(m.body) LIKE '%https://%')"
        else:
            visual = "(shared.content_type LIKE 'image/%' OR shared.content_type LIKE 'video/%')"
            visual = {'photos': "(shared.content_type LIKE 'image/%' AND shared.content_type != 'image/gif')",
                      'videos': "shared.content_type LIKE 'video/%'", 'gifs': "shared.content_type = 'image/gif'",
                      'stickers': '0'}.get(kind, visual)
            category = f"""EXISTS (SELECT 1 FROM attachments shared WHERE
                (shared.id = m.attachment_id OR shared.id IN
                    (SELECT attachment_id FROM message_attachments WHERE message_id = m.id))
                AND {'NOT ' if kind == 'files' else ''}{visual})"""
        # Provider GIF/sticker bodies contain URLs, but are not ordinary shared links.
        if kind == "media":
            category = f"({category} OR substr(m.body, 1, 15) = '__TAKT_GIPHY__:')"
        elif kind in ('gifs', 'stickers'):
            provider_kind = """CASE
                WHEN substr(m.body, 1, 17) = '__TAKT_GIPHY__:2:' AND json_valid(substr(m.body, 18))
                    THEN json_extract(substr(m.body, 18), '$.kind')
                WHEN substr(m.body, 1, 21) = '__TAKT_GIPHY__:1:gif:' THEN 'gif'
                WHEN substr(m.body, 1, 25) = '__TAKT_GIPHY__:1:sticker:' THEN 'sticker'
                ELSE '' END"""
            category = f"({category} OR (substr(m.body, 1, 15) = '__TAKT_GIPHY__:' AND ({provider_kind}) = '{'gif' if kind == 'gifs' else 'sticker'}'))"
        elif kind == "links":
            category += " AND substr(m.body, 1, 15) != '__TAKT_GIPHY__:'"
        if kind in ('media', 'stickers'):
            category = f"({category} OR {STICKER_SQL})"
        bounds = "m.chat_id = ? AND m.deleted_at IS NULL"
        params = (chat_id,)
        if before:
            bounds += " AND m.id < ?"
            params += (before,)
        where = f"{bounds} AND {category}"
        if kind == "links":
            candidates = connection.execute(
                f"""SELECT m.id, m.body FROM messages m INDEXED BY idx_messages_chat_id JOIN users u ON u.id = m.sender_id
                    JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=? AND m.id>cm.history_after
                    AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
                    WHERE {where} ORDER BY m.id DESC LIMIT 501""", (user_id, *params),
            ).fetchall()
            ids = []
            examined = 0
            for candidate in candidates[:500]:
                examined += 1
                if message_links(candidate["body"]):
                    ids.append(candidate["id"])
                    if len(ids) >= limit:
                        break
            # Only build full message rows for confirmed links.
            page = []
            if ids:
                placeholders = ", ".join("?" for _ in ids)
                page = connection.execute(
                    message_select(f"{bounds} AND m.id IN ({placeholders})") + " ORDER BY m.id DESC",
                    (user_id, *params, *ids),
                ).fetchall()
            return conversation_response({
                "messages": [serialize_message(row, user_id) for row in page],
                "next_before": int(candidates[examined - 1]["id"]) if examined < len(candidates) else None,
            })
        rows = connection.execute(
            message_select(where) + " ORDER BY m.id DESC LIMIT ?", (user_id, *params, limit + 1),
        ).fetchall()
        page = rows[:limit]
        return conversation_response({
            "messages": [serialize_message(row, user_id) for row in page],
            "next_before": int(page[-1]["id"]) if len(rows) > limit else None,
        })

    @app.get("/api/chats/<int:chat_id>/pinned")
    @login_required
    def api_pinned_messages(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        return conversation_response({"pinned_messages": pinned_messages_for_chat(connection, chat_id, user_id)})

    @app.get("/api/chats/<int:chat_id>/messages")
    @login_required
    def api_messages(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        # Read markers and their bounds must refer to the same membership.
        connection.execute("BEGIN IMMEDIATE" if request.args.get("read") == "1" else "BEGIN")
        membership = connection.execute(
            """SELECT history_after FROM chat_members WHERE chat_id=? AND user_id=?
               AND trashed_at IS NULL AND removed_at IS NULL""", (chat_id, user_id)
        ).fetchone()
        if not membership:
            return jsonify({"error": "Диалог не найден"}), 404
        floor = int(membership["history_after"])
        try:
            focus_id = int(request.args.get("focus", "0"))
            before_id = int(request.args.get("before", "0"))
            after_id = int(request.args.get("after", "0"))
            page_limit = int(request.args.get("limit", "500"))
            if (not 0 <= focus_id <= MAX_MESSAGE_ID or not 0 <= before_id <= MAX_MESSAGE_ID
                    or not 0 <= after_id <= MAX_MESSAGE_ID or sum(bool(value) for value in (focus_id, before_id, after_id)) > 1
                    or not 1 <= page_limit <= 500):
                raise ValueError
        except ValueError:
            return jsonify({"error": "Некорректное сообщение"}), 400
        try:
            through_value = request.args.get("through")
            read_through = int(through_value) if through_value is not None else None
            if read_through is not None and not 0 <= read_through <= MAX_MESSAGE_ID:
                raise ValueError
        except ValueError:
            return jsonify({"error": "Некорректное сообщение"}), 400
        if focus_id and not connection.execute(
            "SELECT 1 FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL AND id>?", (focus_id, chat_id, floor)
        ).fetchone():
            return jsonify({"error": "Сообщение больше недоступно"}), 404
        if request.args.get("read") == "1" and not focus_id and not before_id:
            expected = str(session.get("csrf_token", ""))
            received = request.headers.get("X-CSRF-Token", "")
            legacy_native = bool(request.headers.get("X-Takt-Device-Id")) and request.headers.get("X-Takt-Device-Id") == request_device_id() and request.headers.get("Sec-Fetch-Site", "") not in {"cross-site", "same-site"}
            if not legacy_native and (not expected or not hmac.compare_digest(expected, received)):
                return jsonify({"error": "Сеанс устарел. Обновите страницу", "code": "CSRF"}), 403
            read_at = utc_now()
            previous_read = connection.execute(
                "SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = ?", (user_id, chat_id)
            ).fetchone()
            latest = connection.execute("SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE chat_id = ? AND id>?", (chat_id, floor)).fetchone()
            read_through = min(read_through, int(latest["id"])) if read_through is not None else int(latest["id"])
            if read_through <= floor:
                read_through = 0
            newly_delivered = connection.execute(
                "SELECT created_at FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND id <= ? AND id>? AND sender_id != ? AND delivered_at IS NULL",
                (chat_id, read_through, floor, user_id),
            ).fetchall()
            connection.execute(
                "UPDATE messages INDEXED BY idx_messages_chat_id SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE chat_id = ? AND id <= ? AND id>? AND sender_id != ? AND read_at IS NULL",
                (read_at, read_at, chat_id, read_through, floor, user_id),
            )
            record_delivery_latency_batch(connection, [message["created_at"] for message in newly_delivered], read_at)
            connection.execute(
                """
                INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, chat_id) DO UPDATE SET
                    last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
                    updated_at = excluded.updated_at
                """,
                (user_id, chat_id, read_through, read_at),
            )
            connection.execute(
                "UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE user_id = ? AND chat_id = ? AND status = 'active' AND kind <> 'reminder' AND (message_id IS NULL OR message_id <= ?)",
                (user_id, chat_id, read_through),
            )
            if read_through > int(previous_read["last_read_message_id"] if previous_read else 0):
                emit_chat_event(connection, chat_id, "read", {
                    "user_id": user_id, "last_read_message_id": read_through, "read_at": read_at,
                })
            connection.commit()
            if read_through > int(previous_read["last_read_message_id"] if previous_read else 0):
                schedule_notification_read_sync(current_app.config, user_id, chat_id, read_through)
            if request.args.get("ack") == "1" and through_value is not None and not after_id:
                return conversation_response({"ok": True})
        chat = connection.execute(
            """SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
                      cm.role AS current_role,cm.history_after,cm.events_after
               FROM chats c JOIN chat_members cm ON c.id=cm.chat_id WHERE c.id=? AND cm.user_id=?
               AND cm.trashed_at IS NULL AND cm.removed_at IS NULL""", (chat_id, user_id)
        ).fetchone()
        if not chat:
            return jsonify({"error": "Диалог не найден"}), 404
        bounds = "m.chat_id = ? AND m.deleted_at IS NULL"
        next_before = next_after = None
        if focus_id:
            older = connection.execute(
                message_select(f"{bounds} AND m.id <= ?") + " ORDER BY m.id DESC LIMIT 32", (user_id, chat_id, focus_id),
            ).fetchall()
            newer = connection.execute(
                message_select(f"{bounds} AND m.id > ?") + " ORDER BY m.id LIMIT 31", (user_id, chat_id, focus_id),
            ).fetchall()
            rows = older[:31][::-1] + newer[:30]
            if len(older) > 31:
                next_before = int(rows[0]["id"])
            if len(newer) > 30:
                next_after = int(rows[-1]["id"])
        elif after_id:
            complete_only = request.args.get("complete") == "1"
            # Probe with IDs first so an old mobile cache can fall back to the
            # latest page without building or transferring an unusable delta.
            available = connection.execute(
                "SELECT id FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?",
                (chat_id, max(after_id, floor), page_limit + 1),
            ).fetchall() if complete_only else []
            if len(available) > page_limit:
                rows = []
                next_after = int(available[page_limit - 1]["id"])
            else:
                ahead = connection.execute(
                    message_select(f"{bounds} AND m.id > ?") + " ORDER BY m.id LIMIT ?",
                    (user_id, chat_id, after_id, page_limit + 1),
                ).fetchall()
                more = len(ahead) > page_limit
                rows = [] if complete_only and more else ahead[:page_limit]
                if more:
                    next_after = int(ahead[page_limit - 1]["id"])
            if rows and connection.execute(
                "SELECT 1 FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND deleted_at IS NULL AND id < ? AND id>? LIMIT 1",
                (chat_id, rows[0]["id"], floor),
            ).fetchone():
                next_before = int(rows[0]["id"])
        else:
            params = (chat_id, page_limit + 1)
            if before_id:
                bounds += " AND m.id < ?"
                params = (chat_id, before_id, page_limit + 1)
            latest = connection.execute(
                message_select(bounds) + " ORDER BY m.id DESC LIMIT ?", (user_id, *params),
            ).fetchall()
            rows = latest[:page_limit][::-1]
            if len(latest) > page_limit:
                next_before = int(rows[0]["id"])
        return conversation_response({
            "chat": chat_for_user(connection, chat, user_id),
            "messages": [serialize_message(row, user_id) for row in rows],
            "pinned_messages": pinned_messages_for_chat(connection, chat_id, user_id),
            "focus_message_id": focus_id,
            "next_before": next_before,
            "next_after": next_after,
        })
