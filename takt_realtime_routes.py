import hashlib
import json
import re
import sqlite3
import time
from datetime import UTC, datetime, timedelta

from flask import Flask, Response, jsonify, request, session

import takt_chat_access


def _current_message_previews(connection, user_id, events):
    """Do not replay deleted or replaced plaintext, including nested quotes.

    Check one page in a single query. Keep cursor positions and invalidations
    so clients can still fetch the authoritative history after an edit.
    """
    def valid(value):
        return type(value) is int and 0 < value < 2**53

    refs, ids = [], set()
    for event in events:
        payload = event["payload"]
        message_id = payload.get("message_id") if event["kind"] == "message" else None
        reply = payload.get("reply")
        quoted = payload.get("reply_to_id") or (reply.get("id") if isinstance(reply, dict) else None)
        if valid(message_id):
            ids.add(message_id)
        if valid(quoted):
            ids.add(quoted)
        if event["kind"] == "message" or quoted or reply:
            refs.append((event, message_id, quoted))

    current = {}
    if ids:
        placeholders = ",".join("?" for _ in ids)
        current = {row["id"]: row for row in connection.execute(
            f"""SELECT m.id, m.chat_id, m.edited_at, cm.events_after FROM messages m
                JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=?
                WHERE m.id IN ({placeholders}) AND m.deleted_at IS NULL AND m.id>cm.history_after
                  AND cm.removed_at IS NULL AND cm.trashed_at IS NULL""", [user_id, *ids]
        )}

    def visible(event, mid):
        row = current.get(mid) if valid(mid) else None
        return (row and event["chat_id"] == row["chat_id"] and event["id"] > row["events_after"]
                and (not row["edited_at"] or row["edited_at"] < event["created_at"]))

    accepted = set()
    for event, mid, quoted in refs:
        payload = event["payload"]
        if event["kind"] == "message":
            if not visible(event, mid):
                replacement = {"requires_history": True}
                if valid(mid):
                    replacement["message_id"] = mid
                event.update(kind="chat", payload=replacement)
                continue
            accepted.add(mid)
        if (quoted or payload.get("reply")) and not visible(event, quoted):
            for key in ("reply_to_id", "reply", "reply_quote"):
                payload.pop(key, None)
    return accepted


def register_realtime_routes(
    app: Flask, *, release_poll, session_binding, login_required, csrf_required, current_user_id, get_db, session_credentials_revoked,
    request_supports_feeds, utc_now, record_delivery_latency_batch, user_is_online, emit_presence_event,
    require_membership, feed_write_response, blocked_response, emit_chat_event,
) -> None:
    def confirm_delivery(connection, user_id, message_ids, supports_feeds):
        if message_ids:
            # Re-check membership in the write itself. An event may predate a
            # removal, history restriction or deletion, and receipts can retry.
            delivered_at = utc_now()
            placeholders = ",".join("?" for _ in message_ids)
            delivered_rows = connection.execute(
                f"UPDATE messages SET delivered_at = ? WHERE id IN ({placeholders}) "
                "AND sender_id != ? AND delivered_at IS NULL AND deleted_at IS NULL "
                "AND EXISTS (SELECT 1 FROM chat_members cm JOIN chats c ON c.id=cm.chat_id "
                "WHERE cm.user_id=? AND cm.chat_id=messages.chat_id AND cm.removed_at IS NULL "
                "AND cm.trashed_at IS NULL AND messages.id>cm.history_after AND (? OR c.feed_key IS NULL)) "
                "RETURNING id, sender_id, chat_id, created_at",
                [delivered_at, *message_ids, user_id, user_id, supports_feeds],
            ).fetchall()
            if delivered_rows:
                record_delivery_latency_batch(connection, [row["created_at"] for row in delivered_rows], delivered_at)
                connection.executemany(
                    "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'delivery', ?, ?)",
                    [
                        (int(row["sender_id"]), int(row["chat_id"]), json.dumps({
                            "message_id": int(row["id"]), "delivered_at": delivered_at,
                        }, separators=(",", ":")), delivered_at)
                        for row in delivered_rows
                    ],
                )

    def write_receipts(items):
        connection = get_db()
        connection.execute("BEGIN IMMEDIATE")
        try:
            accepted = []
            for user_id, binding, ids, feeds in items:
                # Every queued device gets its own in-transaction revocation
                # check. The leader's login cannot authorize another session.
                allowed = not session_credentials_revoked(connection, user_id, binding=binding)
                if allowed:
                    confirm_delivery(connection, user_id, ids, feeds)
                accepted.append(allowed)
            connection.commit()
            return accepted
        except BaseException:
            connection.rollback()
            raise

    @app.post("/api/delivery")
    @login_required
    @csrf_required
    def api_delivery() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True)
        ids = payload.get("message_ids") if isinstance(payload, dict) else None
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 100
                or any(type(mid) is not int or not 0 < mid < 2**53 for mid in ids)):
            return jsonify({"error": "Некорректный список сообщений"}), 400
        item = (int(current_user_id()), session_binding(), set(ids), request_supports_feeds())
        worker = app.extensions.get('realtime_worker')
        if worker and worker.local():
            release_poll()
            allowed = worker.batch('delivery', item, write_receipts, weight=len(ids))
        else:
            allowed = write_receipts([item])[0]
        if not allowed:
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        # Do not reveal whether an id exists, belongs to another chat or has
        # already been acknowledged by a different device.
        return jsonify({"ok": True})

    @app.get("/api/events")
    @login_required
    def api_events() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        supports_feeds = request_supports_feeds()
        client_receipt = request.args.get("receipt") == "client-v1"
        after = min(2**53 - 1, max(0, request.args.get("after", default=0, type=int) or 0))
        wait_ms = min(25000, max(0, request.args.get("wait", default=20000, type=int) or 0))
        deadline = time.monotonic() + wait_ms / 1000
        rows: list[sqlite3.Row] = []
        with app.extensions['event_wakeups'].subscribe(user_id) as wakeup:
            while True:
                # A long poll may have been waiting when another device revoked
                # its credentials. Do not expose events that arrived afterwards.
                if session_credentials_revoked(connection, user_id):
                    return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
                rows = connection.execute(
                    "SELECT e.id, e.chat_id, e.kind, e.payload, e.created_at, "
                    "cm.history_after, cm.events_after, c.feed_key IS NOT NULL AS feed_chat "
                    "FROM realtime_events e LEFT JOIN chats c ON c.id=e.chat_id "
                    "LEFT JOIN chat_members cm ON cm.chat_id=e.chat_id AND cm.user_id=e.user_id "
                    "AND cm.trashed_at IS NULL AND cm.removed_at IS NULL "
                    "WHERE e.user_id = ? AND e.id > ? ORDER BY e.id LIMIT 100",
                    (user_id, after),
                ).fetchall()
                remaining = deadline - time.monotonic()
                if rows or remaining <= 0:
                    break
                # No session lock, cursor or transaction needs to stay open
                # during a long poll. Revalidate credentials after every wake.
                if app.extensions.get('realtime_worker'):
                    release_poll()
                wakeup.wait(min(2, remaining))
                wakeup.clear()
                connection = get_db()
        # Read the low watermark *after* reading the page. A concurrent trim
        # can then cause a harmless resync, never a silently skipped prefix.
        offset = connection.execute(
            "SELECT deleted_through FROM realtime_offsets WHERE user_id=?", (user_id,)
        ).fetchone()
        floor = int(offset[0]) if offset else 0
        stale = after < floor
        events = []
        if stale:
            rows = []
            if not client_receipt:
                # 0.8.209 understands ordinary chat invalidations. Ask it to
                # refresh state and recent windows, then replay retained pages.
                chats = connection.execute(
                    "SELECT c.id FROM chat_members cm JOIN chats c ON c.id=cm.chat_id "
                    "WHERE cm.user_id=? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL "
                    "AND (? OR c.feed_key IS NULL) ORDER BY c.id DESC LIMIT 100",
                    (user_id, supports_feeds),
                ).fetchall()
                now = utc_now()
                events = [{"id": floor, "kind": "chat", "chat_id": chat[0], "created_at": now,
                           "payload": {"action": "resync", "requires_history": True}}
                          for chat in chats or [(None,)]]
        for row in rows:
            event = dict(row)
            history_after = event.pop("history_after")
            events_after = event.pop("events_after")
            feed_chat = event.pop("feed_chat")
            if feed_chat and not supports_feeds:
                # Advance the raw event cursor without exposing a new chat to an old client.
                continue
            if events_after is not None and row["id"] <= events_after:
                continue  # An earlier membership cannot revoke the new one.
            if row["chat_id"] is not None and events_after is None:
                # Retain the cursor, never the revoked chat's queued plaintext.
                event.update(kind="chat", payload={"action": "access-revoked"})
                events.append(event)
                continue
            try:
                payload = json.loads(row["payload"] or "{}")
                if not isinstance(payload, dict):
                    raise ValueError("Event payload must be an object")
                if history_after and type(payload.get("message_id")) is int and payload["message_id"] <= history_after:
                    continue
                event["payload"] = payload
            except (ValueError, TypeError):
                # Recover events written by older releases that cut JSON at
                # 12 KB. Keep the cursor and chat so clients can reconcile it.
                event.update(kind="chat", payload={"action": "resync", "requires_history": True})
            events.append(event)
        if session_credentials_revoked(connection, user_id):
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        message_ids = _current_message_previews(connection, user_id, events)
        if not client_receipt and message_ids:
            confirm_delivery(connection, user_id, message_ids, supports_feeds)
            connection.commit()
        latest_row = connection.execute(
            "SELECT COALESCE(MAX(id), 0) AS id FROM realtime_events WHERE user_id = ?", (user_id,)
        ).fetchone()
        if session_credentials_revoked(connection, user_id):
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        cursor = int(rows[-1]["id"]) if rows else max(after, floor)
        response = jsonify({"events": events, "cursor": cursor, "latest_cursor": int(latest_row["id"]),
                            "connected": True, "resync_required": stale, "receipt": "client-v1"})
        # Event cursors are user-specific and the same URL is intentionally
        # reused until an event arrives. Cellular proxies must never replay an
        # earlier empty long-poll response.
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        return response

    @app.post("/api/presence")
    @login_required
    @csrf_required
    def api_presence() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        active = payload.get("active") is not False
        raw_presence_id = str(payload.get("presence_id") or request.headers.get("X-Takt-Device-Id") or "legacy")
        presence_id = raw_presence_id.strip()[:96]
        if not re.fullmatch(r"[A-Za-z0-9._:-]{1,96}", presence_id):
            return jsonify({"error": "Некорректный идентификатор присутствия"}), 400
        now_epoch = int(datetime.now(UTC).timestamp())
        connection.execute("DELETE FROM user_presence_sessions WHERE active_until <= ?", (now_epoch,))
        was_online = user_is_online(connection, user_id)
        now = utc_now()
        connection.execute("UPDATE users SET last_seen = ? WHERE id = ?", (now, user_id))
        if active:
            connection.execute(
                """INSERT INTO user_presence_sessions (user_id, presence_id, active_until, last_seen) VALUES (?, ?, ?, ?)
                   ON CONFLICT(user_id, presence_id) DO UPDATE SET active_until = excluded.active_until, last_seen = excluded.last_seen""",
                (user_id, presence_id, now_epoch + 45, now),
            )
        else:
            connection.execute(
                "DELETE FROM user_presence_sessions WHERE user_id = ? AND presence_id = ?", (user_id, presence_id)
            )
        online = user_is_online(connection, user_id)
        if online != was_online:
            emit_presence_event(connection, user_id, online)
        alert = False
        if active:
            digest = hashlib.sha256(session.get("csrf_token", "").encode()).hexdigest()
            alert = connection.execute("DELETE FROM pending_login_alerts WHERE binding=?", (digest,)).rowcount > 0
        connection.commit()
        return jsonify({"ok": True, "online": online, "last_seen": now, "login_alert": alert})

    @app.post("/api/chats/<int:chat_id>/typing")
    @login_required
    @csrf_required
    def api_typing(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        if not takt_chat_access.require_write(connection, chat_id, user_id):
            return jsonify({"error": "Отправка сообщений ограничена", "code": "CHAT_RESTRICTED"}), 403
        if readonly := feed_write_response(connection, chat_id):
            return readonly
        if blocked := blocked_response(connection, chat_id, user_id):
            return blocked
        typing = bool((request.get_json(silent=True) or {}).get("typing"))
        now = datetime.now(UTC)
        expires_at = (now + timedelta(seconds=6.5)).isoformat(timespec="milliseconds")
        if typing:
            connection.execute(
                """
                INSERT INTO chat_typing_state (chat_id, user_id, expires_at) VALUES (?, ?, ?)
                ON CONFLICT(chat_id, user_id) DO UPDATE SET expires_at = excluded.expires_at
                """, (chat_id, user_id, expires_at),
            )
        else:
            connection.execute("DELETE FROM chat_typing_state WHERE chat_id = ? AND user_id = ?", (chat_id, user_id))
        user = connection.execute("SELECT display_name FROM users WHERE id = ?", (user_id,)).fetchone()
        emit_chat_event(connection, chat_id, "typing", {
            "user_id": user_id, "name": user["display_name"] if user else "", "typing": typing,
            "expires_at": expires_at if typing else now.isoformat(timespec="milliseconds"),
        }, user_id)
        connection.commit()
        return jsonify({"ok": True, "typing": typing, "expires_at": expires_at if typing else None})
