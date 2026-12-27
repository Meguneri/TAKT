import sqlite3

from flask import Flask, Response, current_app

import takt_calls
import takt_feeds
from takt_conversation_reads import conversation_response


def fetch_chat_rows(connection: sqlite3.Connection, chat_ids: set[int]) -> dict[int, sqlite3.Row]:
    """Load chat rows for several items in one pass instead of a query per item."""
    unique_ids = sorted({int(chat_id) for chat_id in chat_ids if chat_id})
    if not unique_ids:
        return {}
    rows: dict[int, sqlite3.Row] = {}
    for offset in range(0, len(unique_ids), 400):
        batch = unique_ids[offset:offset + 400]
        placeholders = ",".join("?" for _ in batch)
        for row in connection.execute(f"SELECT * FROM chats WHERE id IN ({placeholders})", batch).fetchall():
            rows[int(row["id"])] = row
    return rows


def register_state_routes(
    app: Flask, *, expire_calls, login_required, current_user_id, get_db, ensure_saved_chat, request_supports_feeds,
    ensure_test_companion, reactivate_due_inbox, chat_summary_batch, chat_for_user, notification_avatar_url,
    system_event_label, provider_media_from_body, plain_message_summary, serialize_user, appearance_for_user,
) -> None:
    @app.get("/api/state")
    @login_required
    def api_state() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        expire_calls(connection, user_id)
        ensure_saved_chat(connection, user_id)
        supports_feeds = request_supports_feeds()
        feeds = takt_feeds.catalog(connection, user_id) if current_app.config["FEEDS_ENABLED"] and supports_feeds else []
        cursor_row = connection.execute(
            """SELECT COALESCE(MAX(id),0) AS cursor,
                      COALESCE((SELECT deleted_through FROM realtime_offsets WHERE user_id=?),0) AS replay_floor
               FROM realtime_events WHERE user_id=?""", (user_id, user_id)
        ).fetchone()
        if current_app.config["DEMO_MODE"]:
            ensure_test_companion(connection, user_id)
        reactivate_due_inbox(connection, user_id)
        connection.commit()
        user = connection.execute("SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?", (user_id,)).fetchone()
        chats = connection.execute(
            """
            SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
                   cm.role AS current_role, cm.history_after, cm.events_after,
                   CASE WHEN cm.role='admin' AND c.kind='group' AND c.feed_key IS NULL THEN (
                       SELECT COUNT(*) FROM group_join_requests r JOIN chat_invites i ON i.token=r.token
                       WHERE r.chat_id=c.id AND i.revoked_at IS NULL
                         AND i.expires_at>strftime('%Y-%m-%dT%H:%M:%S+00:00','now')
                   ) END AS pending_requests,
                   (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id AND members.removed_at IS NULL) AS member_count,
                   m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
                   m.sender_id AS last_sender_id, last_sender.display_name AS last_sender, last_sender.avatar AS last_avatar,
                   last_quoted.id AS last_reply_to_id,
                   CASE WHEN last_quoted.id IS NOT NULL THEN m.reply_quote ELSE '' END AS last_reply_quote,
                   last_quoted.body AS last_reply_body,
                   last_quoted.deleted_at AS last_reply_deleted_at,
                   last_quoted_sender.display_name AS last_reply_sender,
                   last_sent.id AS last_sent_message_id, last_sent.read_at AS last_sent_read_at,
                   COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count,
                   COALESCE((
                       SELECT COUNT(*) FROM messages unread INDEXED BY idx_messages_chat_id
                       WHERE unread.chat_id = c.id AND unread.sender_id != ? AND unread.deleted_at IS NULL
                         AND unread.id > MAX(cm.history_after, COALESCE((
                             SELECT state.last_read_message_id FROM chat_read_state state
                             WHERE state.user_id = ? AND state.chat_id = c.id
                         ), 0))
                   ), 0) AS unread_count
            FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
              AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
            -- History pages and read receipts use commit IDs. An upload can
            -- acquire its timestamp before a concurrent message is published.
            LEFT JOIN messages m ON m.id = (
                SELECT id FROM messages INDEXED BY idx_messages_chat_id
                WHERE chat_id = c.id AND id>cm.history_after AND deleted_at IS NULL ORDER BY id DESC LIMIT 1
            )
            LEFT JOIN messages last_sent ON last_sent.id = (
                -- Only the publisher can post to an automatic feed.
                SELECT id FROM messages INDEXED BY idx_messages_chat_id WHERE (c.feed_key IS NULL OR cm.role = 'admin')
                  AND chat_id = c.id AND id>cm.history_after AND sender_id = ? AND deleted_at IS NULL
                ORDER BY id DESC LIMIT 1
            )
            LEFT JOIN users last_sender ON last_sender.id = m.sender_id
            LEFT JOIN messages last_quoted ON last_quoted.id = m.reply_to_id AND last_quoted.chat_id=c.id AND last_quoted.id>cm.history_after
            LEFT JOIN users last_quoted_sender ON last_quoted_sender.id = last_quoted.sender_id
            WHERE (? OR c.feed_key IS NULL)
            ORDER BY CASE WHEN c.saved_owner_id = ? THEN 0 ELSE 1 END,
                     COALESCE(m.created_at, c.created_at) DESC, c.id DESC
            """, (user_id, user_id, user_id, user_id, user_id, supports_feeds, user_id),
        ).fetchall()
        inbox = connection.execute(
            """
            SELECT i.id, i.chat_id, i.message_id, i.kind, i.status, i.remind_at, i.note,
                   c.id AS id_for_chat, c.title, c.kind AS chat_kind, c.avatar, c.accent, m.body, m.created_at,
                   sender.id AS sender_id, sender.display_name AS sender
            FROM inbox_items i JOIN chats c ON c.id = i.chat_id
            JOIN chat_members cm ON cm.chat_id = i.chat_id AND cm.user_id = i.user_id
              AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
            LEFT JOIN messages m ON m.id = i.message_id AND m.chat_id = i.chat_id
            LEFT JOIN users sender ON sender.id = m.sender_id
            WHERE i.user_id = ? AND i.status IN ('active', 'later') AND (i.message_id IS NULL OR i.message_id>cm.history_after)
              AND (? OR c.feed_key IS NULL)
            ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
            """, (user_id, supports_feeds),
        ).fetchall()
        drafts = connection.execute(
            """
            SELECT d.chat_id, d.body, d.reply_to_id, d.reply_quote, d.updated_at,
                   quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
                   sender.display_name AS reply_sender
            FROM drafts d JOIN chats c ON c.id = d.chat_id
            LEFT JOIN messages quoted ON quoted.id = d.reply_to_id
            LEFT JOIN users sender ON sender.id = quoted.sender_id
            WHERE d.user_id = ? AND (? OR c.feed_key IS NULL) AND EXISTS (
              SELECT 1 FROM chat_members cm WHERE cm.chat_id = d.chat_id AND cm.user_id = d.user_id
                AND cm.trashed_at IS NULL AND cm.removed_at IS NULL AND cm.role!='restricted'
                AND (d.reply_to_id IS NULL OR (quoted.chat_id=cm.chat_id AND d.reply_to_id>cm.history_after))
            ) ORDER BY d.updated_at DESC
            """, (user_id, supports_feeds),
        ).fetchall()
        calls = connection.execute(
            """
            SELECT calls.*, chats.title, chats.kind AS chat_kind, chats.avatar, chats.accent,
                   EXISTS(SELECT 1 FROM messages m WHERE m.sender_id=calls.initiator_id AND m.chat_id=calls.chat_id
                          AND m.client_id='call-' || calls.id AND m.kind='system') AS missed,
                   initiator.display_name AS initiator_name
            FROM calls JOIN chats ON chats.id = calls.chat_id
            JOIN chat_members membership ON membership.chat_id = calls.chat_id AND membership.user_id = ?
              AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
            JOIN users initiator ON initiator.id = calls.initiator_id
            WHERE (? OR chats.feed_key IS NULL)
              AND (chats.kind='direct' OR membership.events_after=0 OR calls.created_at>membership.joined_at)
            ORDER BY calls.created_at DESC LIMIT 25
            """, (user_id, supports_feeds),
        ).fetchall()
        summaries = chat_summary_batch(connection, chats, user_id)
        chat_items = [chat_for_user(connection, row, user_id, summaries) for row in chats]
        chat_items_by_id = {int(chat["id"]): chat for chat in chat_items}
        # Another process may commit a membership between these queries.
        # Only rows missing from the visible chat list need a fallback.
        missing_ids = {int(row["chat_id"]) for items in (inbox, calls) for row in items} - chat_items_by_id.keys()
        for chat_id, row in fetch_chat_rows(connection, missing_ids).items():
            chat_items_by_id[chat_id] = chat_for_user(connection, row, user_id, summaries)

        inbox_attachments = {}
        message_ids = sorted({int(row['message_id']) for row in inbox if row['message_id']})
        for offset in range(0, len(message_ids), 400):
            batch = message_ids[offset:offset + 400]
            placeholders = ','.join('?' for _ in batch)
            for attachment in connection.execute(f'''SELECT link.message_id, a.original_name, a.content_type, a.kind
                FROM message_attachments link JOIN attachments a ON a.id=link.attachment_id
                WHERE link.message_id IN ({placeholders})
                ORDER BY link.message_id, link.position, a.id''', batch):
                inbox_attachments.setdefault(int(attachment["message_id"]), []).append(attachment)
        serialized_inbox = []
        for item in inbox:
            data = dict(item)
            chat = chat_items_by_id.get(int(item["chat_id"]))
            if chat:
                data["title"], data["avatar"] = chat["title"], chat["avatar"]
                data["peer_user_id"] = chat.get("peer_user_id")
            if data.get("sender_id"):
                data["notification_avatar"] = notification_avatar_url(
                    str(current_app.config["SECRET_KEY"]), int(data["sender_id"])
                )
            item_label = system_event_label(str(data.get("body") or ""), user_id)
            item_media = provider_media_from_body(str(data.get("body") or ""))
            if item_label:
                data["body"] = item_label
            elif item_media:
                data["body"] = "Стикер" if item_media["kind"] == "sticker" else "GIF"
            else:
                attachments = inbox_attachments.get(int(data.get("message_id") or 0), [])
                data["body"] = plain_message_summary(data.get("body"), attachments[0] if attachments else None, len(attachments))
            serialized_inbox.append(data)

        serialized_calls = []
        for item in calls:
            data = dict(item)
            chat = chat_items_by_id.get(int(item["chat_id"]))
            if chat:
                data["title"], data["avatar"] = chat.get("title"), chat.get("avatar")
            data["ring_timeout"] = takt_calls.RING_SECONDS
            data["ice_routes"] = True
            serialized_calls.append(data)
        incoming_call = next((call for call in serialized_calls if call["status"] == "ringing" and call["initiator_id"] != user_id), None)
        session_count = connection.execute("SELECT COUNT(*) AS total FROM app_sessions WHERE user_id = ? AND revoked_at IS NULL", (user_id,)).fetchone()["total"]
        return conversation_response({
            "current_user": serialize_user(user),
            "appearance": appearance_for_user(connection, user_id),
            "chats": chat_items,
            "feeds": feeds,
            "inbox": serialized_inbox,
            "drafts": [dict(item) | {"reply": {"id": item["reply_to_id"], "body": item["reply_body"], "quote": item["reply_quote"], "media": provider_media_from_body(str(item["reply_body"] or "")), "sender": item["reply_sender"]} if item["reply_to_id"] and not item["reply_deleted_at"] else None} for item in drafts],
            "calls": serialized_calls,
            "incoming_call": incoming_call,
            "session_count": session_count,
            "receipt": "client-v1",
            "replay_floor": int(cursor_row["replay_floor"]),
            "event_cursor": int(cursor_row["cursor"] if cursor_row else 0),
        })
