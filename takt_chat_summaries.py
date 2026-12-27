"""Per-request chat presentation. Preload related data once per result page."""
from __future__ import annotations

import re
import sqlite3
from datetime import UTC, datetime
from typing import Any

import takt_feeds
from takt_message_content import message_preview_slice, provider_media_from_body, system_event_label
from takt_message_rows import TEST_COMPANION_PLATFORM_ID, attachment_payload

SAVED_CHAT_TITLE = "Избранное"
_DECISION = re.compile(r"решил|договор|перенос|утверд|выбра|итог|будет", re.I)
_ACTION = re.compile(r"\?|нужно|пожалуйста|пришл|проверь|ответ|подтверд|сдела", re.I)


def extract_chat_summary(connection: sqlite3.Connection, chat_id: int, user_id: int) -> dict[str, Any]:
    """Summarize the last 120 visible messages of an already authorized chat."""
    rows = connection.execute("""
        SELECT m.id, m.body, m.transcript, m.attachment_id, m.created_at, u.display_name, a.original_name
        FROM messages m JOIN users u ON u.id=m.sender_id
        LEFT JOIN attachments a ON a.id=m.attachment_id
        JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=? AND m.id>cm.history_after
        WHERE m.chat_id=? AND m.deleted_at IS NULL AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
        ORDER BY m.id DESC LIMIT 120
    """, (user_id, chat_id))
    decisions, actions, files = [], [], []
    source_count = other_count = 0
    # Newest first lets us stop classifying full categories. Still count
    # every source once, even when the same message belongs to several lists.
    for row in rows:
        source_count += 1
        text = f"{row['body'] or ''} {row['transcript'] or ''}" if len(decisions) < 4 or len(actions) < 4 else ""
        decision = len(decisions) < 4 and _DECISION.search(text)
        action = len(actions) < 4 and _ACTION.search(text)
        file = len(files) < 4 and row["attachment_id"]
        if not (decision or action or file):
            other_count += 1
            continue
        entry = {
            "message_id": row["id"], "sender": row["display_name"], "created_at": row["created_at"],
            "text": str(row["transcript"] or row["body"] or row["original_name"] or "")[:240],
        }
        if decision:
            decisions.append(entry)
        if action:
            actions.append(entry)
        if file:
            files.append(entry)
    return {
        "source_count": source_count, "other_count": other_count, "method": "extractive",
        "decisions": decisions[::-1], "actions": actions[::-1], "files": files[::-1],
    }


def _peers(connection: sqlite3.Connection, ids: list[int], user_id: int) -> dict[int, sqlite3.Row]:
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    result = {}
    peers = connection.execute(f"""
        SELECT cm.chat_id, u.id, u.username, u.display_name, u.avatar, u.bio, u.platform_user_id, u.last_seen,
               EXISTS(SELECT 1 FROM account_security s WHERE s.user_id=u.id AND s.deleted_at IS NOT NULL) AS account_deleted,
               EXISTS(SELECT 1 FROM user_presence_sessions p WHERE p.user_id=u.id AND p.active_until>?) AS online,
               EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=u.id) AS blocked_by_me,
               EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=u.id AND b.blocked_id=?) AS blocked_me
        FROM chat_members cm JOIN chats c ON c.id=cm.chat_id AND c.kind='direct'
        JOIN users u ON u.id=cm.user_id
        WHERE cm.chat_id IN ({placeholders}) AND u.id != ? ORDER BY cm.chat_id, u.id
    """, [int(datetime.now(UTC).timestamp()), user_id, user_id, *ids, user_id]).fetchall()
    for peer in peers:
        result.setdefault(int(peer["chat_id"]), peer)
    return result


def chat_summary_batch(connection: sqlite3.Connection, chats: list[sqlite3.Row], user_id: int) -> dict[str, dict]:
    """Fetch enrichment in bounded batches without changing chat visibility or order."""
    result: dict[str, dict] = {"attachments": {}, "peers": {}, "online": {}, "notification_modes": {}}
    for offset in range(0, len(chats), 400):
        batch = chats[offset:offset + 400]
        ids = [int(row["id"]) for row in batch]
        placeholders = ",".join("?" for _ in ids)
        preferences = connection.execute(f"""
            SELECT chat_id, mode FROM chat_notification_settings
            WHERE user_id=? AND chat_id IN ({placeholders})
        """, [user_id, *ids]).fetchall()
        result["notification_modes"].update({int(row["chat_id"]): row["mode"] for row in preferences})
        # Chat lists include reply IDs, trash rows have only the last ID,
        # search rows contain neither. Each SQL result shares one projection.
        message_keys = [key for key in ("last_message_id", "last_reply_to_id") if key in batch[0].keys()]
        message_ids = sorted({
            int(row[key]) for row in batch for key in message_keys if row[key]
        })
        if message_ids:
            message_placeholders = ",".join("?" for _ in message_ids)
            attachments = connection.execute(f"""
                SELECT * FROM (
                    SELECT link.message_id, a.id, a.original_name, a.content_type, a.size, a.kind, a.width, a.height, a.spoiler,
                           COUNT(*) OVER (PARTITION BY link.message_id) AS attachment_count,
                           ROW_NUMBER() OVER (PARTITION BY link.message_id ORDER BY link.position, a.id) AS position_rank
                    FROM message_attachments link JOIN attachments a ON a.id = link.attachment_id
                    WHERE link.message_id IN ({message_placeholders})
                ) WHERE position_rank = 1
            """, message_ids).fetchall()
            result["attachments"].update({int(row["message_id"]): row for row in attachments})
        direct_ids = [int(row["id"]) for row in batch if row["kind"] == "direct"]
        result["peers"].update(_peers(connection, direct_ids, user_id))
        group_ids = [int(row["id"]) for row in batch if row["kind"] != "direct"]
        if not group_ids:
            continue
        placeholders = ",".join("?" for _ in group_ids)
        online = connection.execute(f"""
            SELECT cm.chat_id, COUNT(DISTINCT cm.user_id) AS total FROM chat_members cm
            WHERE cm.chat_id IN ({placeholders}) AND cm.removed_at IS NULL
              AND EXISTS(SELECT 1 FROM user_presence_sessions p WHERE p.user_id=cm.user_id AND p.active_until>?)
            GROUP BY cm.chat_id
        """, [*group_ids, int(datetime.now(UTC).timestamp())]).fetchall()
        result["online"].update({int(row["chat_id"]): int(row["total"]) for row in online})
    return result


def chat_for_user(connection: sqlite3.Connection, row: sqlite3.Row, user_id: int, summaries: dict | None = None) -> dict[str, Any]:
    result = dict(row)
    if result["kind"] == "group" and not result.get("feed_key"):
        if "current_role" not in result:
            membership = connection.execute(
                "SELECT role AS current_role,history_after,events_after FROM chat_members WHERE chat_id=? AND user_id=? AND removed_at IS NULL",
                (result["id"], user_id),
            ).fetchone()
            if membership:
                result.update(dict(membership))
        result["read_only"] = result.get("current_role") == "restricted"
    feed = takt_feeds.FEEDS.get(result.get("feed_key"))
    if feed:
        result.update(read_only=True, source_name=feed["source_name"], source_url=feed["source_url"])
    default_mode = "muted" if feed else "all"
    if summaries is not None:
        result["notification_mode"] = summaries["notification_modes"].get(int(result["id"]), default_mode)
    else:
        preference = connection.execute("SELECT mode FROM chat_notification_settings WHERE user_id=? AND chat_id=?",
                                        (user_id, int(result["id"]))).fetchone()
        result["notification_mode"] = preference["mode"] if preference else default_mode
    result["saved"] = int(result.get("saved_owner_id") or 0) == user_id
    result["test_companion"] = False
    result["last_attachment"] = None
    result["last_attachment_count"] = 0
    if result.get("last_message_id"):
        last_attachment = summaries["attachments"].get(int(result["last_message_id"])) if summaries is not None else connection.execute(
            """SELECT attachment.id, attachment.original_name, attachment.content_type,
                      attachment.size, attachment.kind, attachment.width, attachment.height, attachment.spoiler,
                      (SELECT COUNT(*) FROM message_attachments WHERE message_id = ?) AS attachment_count
               FROM message_attachments link
               JOIN attachments attachment ON attachment.id = link.attachment_id
               WHERE link.message_id = ?
               ORDER BY link.position, attachment.id LIMIT 1""",
            (result["last_message_id"], result["last_message_id"]),
        ).fetchone()
        if last_attachment:
            result["last_attachment"] = attachment_payload(last_attachment)
            result["last_attachment_count"] = int(last_attachment["attachment_count"] or 1)
    # Opening a chat from the list paints a provisional row from the summary alone;
    # without the quote here the reply context would only appear after the history fetch.
    result["last_reply"] = None
    if result.get("last_reply_to_id") and not result.get("last_reply_deleted_at"):
        reply_id = int(result["last_reply_to_id"])
        reply_attachment = summaries["attachments"].get(reply_id) if summaries is not None else None
        reply_attachment_data = attachment_payload(reply_attachment) if reply_attachment else None
        reply_body = str(result.get("last_reply_body") or "")
        reply_media = provider_media_from_body(reply_body)
        result["last_reply"] = {
            "id": reply_id,
            "quote": str(result.get("last_reply_quote") or ""),
            "body": ("Стикер" if reply_media["kind"] == "sticker" else "GIF") if reply_media else message_preview_slice(reply_body),
            "sender": str(result.get("last_reply_sender") or ""),
            "attachment": reply_attachment_data,
            "attachments": [reply_attachment_data] if reply_attachment_data else [],
            "media": reply_media,
        }
    for key in ("last_reply_body", "last_reply_deleted_at", "last_reply_sender"):
        result.pop(key, None)
    preview_label = system_event_label(str(result.get("last_message") or ""), user_id)
    preview_media = provider_media_from_body(str(result.get("last_message") or ""))
    result["last_media"] = preview_media
    if preview_label:
        result["last_message"] = preview_label
    elif preview_media:
        result["last_message"] = "Стикер" if preview_media["kind"] == "sticker" else "GIF"
    if result["saved"]:
        result["title"] = SAVED_CHAT_TITLE
        result["avatar"] = "★"
        result["online"] = False
        result["member_count"] = 1
    elif result["kind"] == "direct":
        chat_id = int(result["id"])
        peers = summaries["peers"] if summaries is not None else _peers(connection, [chat_id], user_id)
        other = peers.get(chat_id)
        if other:
            result["title"], result["avatar"] = other["display_name"], other["avatar"]
            result["test_companion"] = other["platform_user_id"] == TEST_COMPANION_PLATFORM_ID
            result["peer_user_id"] = int(other["id"])
            result["peer_username"] = other["username"]
            result["peer_bio"] = other["bio"]
            result["peer_deleted"] = bool(other["account_deleted"])
            if result["peer_deleted"]:
                result["peer_username"] = ""
                result["read_only"] = True
            result["last_seen"] = other["last_seen"]
            result["online"] = result["test_companion"] or bool(other["online"])
            result["blocked_by_me"] = bool(other["blocked_by_me"])
            result["blocked_me"] = bool(other["blocked_me"])
            if result["blocked_by_me"] or result["blocked_me"]:
                result["online"], result["last_seen"] = False, None
    else:
        online = None if summaries is not None else connection.execute(
            """SELECT COUNT(DISTINCT cm.user_id) AS total FROM chat_members cm
               WHERE cm.chat_id = ? AND cm.removed_at IS NULL AND EXISTS (
                   SELECT 1 FROM user_presence_sessions presence
                   WHERE presence.user_id = cm.user_id AND presence.active_until > ?
               )""",
            (result["id"], int(datetime.now(UTC).timestamp())),
        ).fetchone()
        result["online_count"] = summaries["online"].get(int(result["id"]), 0) if summaries is not None else int(online["total"] if online else 0)
    return result
