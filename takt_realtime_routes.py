import hashlib
import json
import re
import sqlite3
import time
from datetime import UTC, datetime, timedelta

from flask import Flask, Response, jsonify, request, session


def register_realtime_routes(
    app: Flask, *, login_required, csrf_required, current_user_id, get_db, session_credentials_revoked,
    request_supports_feeds, utc_now, record_delivery_latency_batch, user_is_online, emit_presence_event,
    require_membership, feed_write_response, blocked_response, emit_chat_event,
) -> None:
    @app.get("/api/events")
    @login_required
    def api_events() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        supports_feeds = request_supports_feeds()
        after = max(0, request.args.get("after", default=0, type=int) or 0)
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
                    "EXISTS(SELECT 1 FROM chat_members cm WHERE cm.chat_id = e.chat_id AND cm.user_id = e.user_id "
                    "AND cm.trashed_at IS NULL AND cm.removed_at IS NULL) AS chat_access, "
                    "EXISTS(SELECT 1 FROM chats c WHERE c.id = e.chat_id AND c.feed_key IS NOT NULL) AS feed_chat "
                    "FROM realtime_events e WHERE e.user_id = ? AND e.id > ? ORDER BY e.id LIMIT 100",
                    (user_id, after),
                ).fetchall()
                remaining = deadline - time.monotonic()
                if rows or remaining <= 0:
                    break
                wakeup.wait(min(2, remaining))
                wakeup.clear()
        events = []
        for row in rows:
            event = dict(row)
            access = event.pop("chat_access")
            feed_chat = event.pop("feed_chat")
            if feed_chat and not supports_feeds:
                # Advance the raw event cursor without exposing a new chat to an old client.
                continue
            if row["chat_id"] is not None and not access:
                # Retain the cursor, never the revoked chat's queued plaintext.
                event.update(kind="chat", payload={"action": "access-revoked"})
                events.append(event)
                continue
            try:
                payload = json.loads(row["payload"] or "{}")
                if not isinstance(payload, dict):
                    raise ValueError("Event payload must be an object")
                event["payload"] = payload
            except (ValueError, TypeError):
                # Recover events written by older releases that cut JSON at
                # 12 KB. Keep the cursor and chat so clients can reconcile it.
                event.update(kind="chat", payload={"action": "resync", "requires_history": True})
            events.append(event)
        if session_credentials_revoked(connection, user_id):
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        message_ids = {
            event["payload"]["message_id"] for event in events
            if event["kind"] == "message" and isinstance(event["payload"].get("message_id"), int)
        }
        if message_ids:
            delivered_at = utc_now()
            # The event page is bounded at 100 rows. Use one update and emit
            # receipts only for the messages this transaction just delivered.
            placeholders = ",".join("?" for _ in message_ids)
            delivered_rows = connection.execute(
                f"UPDATE messages SET delivered_at = ? WHERE id IN ({placeholders}) "
                "AND sender_id != ? AND delivered_at IS NULL "
                "RETURNING id, sender_id, chat_id, created_at",
                [delivered_at, *message_ids, user_id],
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
            connection.commit()
        latest_row = connection.execute(
            "SELECT COALESCE(MAX(id), 0) AS id FROM realtime_events WHERE user_id = ?", (user_id,)
        ).fetchone()
        if session_credentials_revoked(connection, user_id):
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        response = jsonify({"events": events, "cursor": int(rows[-1]["id"]) if rows else after,
                            "latest_cursor": int(latest_row["id"]), "connected": True})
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
