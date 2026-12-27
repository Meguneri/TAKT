"""Query and serialize the canonical message shape for history, search and realtime."""
from __future__ import annotations

import json
import sqlite3
from functools import lru_cache
from typing import Any

from takt_message_content import MESSAGE_TEXT_MAX_CHARACTERS, provider_media_from_body, reply_quote_matches

TEST_COMPANION_PLATFORM_ID = "takt:test-companion"


def attachment_payload(row: sqlite3.Row, prefix: str | None = None) -> dict[str, Any]:
    """Convert an attachment joined to a message, its reply or a chat summary."""
    attachment_id = row[prefix + "attachment_id"] if prefix is not None else row["id"]
    field = prefix + "attachment_" if prefix is not None else ""
    prefix = prefix or ""
    return {
        "id": attachment_id, "name": row[prefix + "original_name"],
        "content_type": row[prefix + "content_type"], "size": row[field + "size"],
        "kind": row[field + "kind"], "width": row[field + "width"], "height": row[field + "height"],
        "spoiler": bool(row[field + "spoiler"]), "url": f"/api/attachments/{attachment_id}",
    }


def _attachments(row: sqlite3.Row, prefix: str = "") -> list[dict[str, Any]]:
    # The common text-only case needs no JSON decoder. A legacy row can have
    # one attachment even if no album links exist.
    raw = row[prefix + "attachments_json"]
    if raw and raw != "[]":
        try:
            group = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            group = []
        items = [{
            "id": item["id"], "name": item.get("name") or "Вложение",
            "content_type": item.get("content_type") or "application/octet-stream",
            "size": item.get("size") or 0, "kind": item.get("kind") or "file",
            "width": item.get("width"), "height": item.get("height"), "spoiler": bool(item.get("spoiler")),
            "url": f"/api/attachments/{item['id']}",
        } for item in group if isinstance(item, dict) and item.get("id")]
        if items:
            return items
    if row[prefix + "attachment_id"]:
        return [attachment_payload(row, prefix)]
    return []


def serialize_message(row: sqlite3.Row, user_id: int) -> dict[str, Any]:
    raw = row["reactions_json"]
    raw_reactions = json.loads(raw) if raw and raw != "[]" else ()
    reaction_map: dict[str, dict[str, Any]] = {}
    for reaction in raw_reactions:
        current = reaction_map.setdefault(reaction["emoji"], {"emoji": reaction["emoji"], "count": 0, "mine": False, "users": []})
        current["users"].append({"id": int(reaction["user_id"]), "display_name": reaction.get("display_name") or "", "avatar": reaction.get("avatar") or ""})
        current["count"] += 1
        current["mine"] = current["mine"] or int(reaction["user_id"]) == user_id
    attachments = [] if row["deleted_at"] else _attachments(row)
    attachment = attachments[0] if attachments else None
    media = None if row["deleted_at"] else provider_media_from_body(str(row["body"] or ""))
    reply_media = provider_media_from_body(str(row["reply_body"] or "")) if row["visible_reply_id"] and not row["reply_deleted_at"] else None
    reply_attachments = _attachments(row, "reply_") if row["visible_reply_id"] and not row["reply_deleted_at"] else []
    return {
        "id": row["id"], "chat_id": row["chat_id"],
        "body": "" if row["deleted_at"] else ("Стикер" if media and media["kind"] == "sticker" else "GIF" if media else row["body"]), "kind": row["kind"],
        "reply_to_id": row["visible_reply_id"], "created_at": row["created_at"], "delivered_at": row["delivered_at"], "read_at": row["read_at"],
        "edited_at": row["edited_at"], "deleted_at": row["deleted_at"], "deleted": bool(row["deleted_at"]),
        "transcript": "" if row["deleted_at"] else (row["transcript"] or ""),
        "mine": row["sender_id"] == user_id, "sender_id": row["sender_id"], "sender": row["display_name"], "client_id": row["client_id"],
        "username": row["username"], "bio": row["bio"], "last_seen": row["last_seen"],
        "online": row["sender_platform_user_id"] == TEST_COMPANION_PLATFORM_ID or bool(row["sender_online"]),
        "avatar": row["avatar"], "attachment": attachment, "attachments": attachments, "media": media, "reactions": list(reaction_map.values()),
        "forward": {
            "id": row["forwarded_from_id"], "sender": row["forwarded_sender"],
            **({"chat_id": row["saved_source_chat_id"]}
               if row["sender_id"] == user_id and row["saved_source_chat_id"] is not None else {}),
        } if row["forwarded_from_id"] else None,
        "reply": {
            "id": row["visible_reply_id"],
            **({"quote": row["reply_quote"]} if row["reply_quote"] else {}),
            "body": "Стикер" if reply_media and reply_media["kind"] == "sticker" else "GIF" if reply_media else row["reply_body"],
            "sender": row["reply_sender"],
            "attachment": reply_attachments[0] if reply_attachments else None,
            "attachments": reply_attachments,
            "media": reply_media,
        } if row["visible_reply_id"] and not row["reply_deleted_at"] else None,
    }


def _album_sql(message_id: str) -> str:
    # Both arguments below are fixed SQL aliases. Album order is part of the API.
    return f"""COALESCE((
                   SELECT json_group_array(json_object(
                       'id', grouped.id, 'name', grouped.original_name,
                       'content_type', grouped.content_type, 'size', grouped.size,
                       'kind', grouped.kind, 'width', grouped.width, 'height', grouped.height, 'spoiler', grouped.spoiler
                   ))
                   FROM (
                       SELECT grouped_attachment.*
                       FROM message_attachments grouped_link
                       JOIN attachments grouped_attachment ON grouped_attachment.id = grouped_link.attachment_id
                       WHERE grouped_link.message_id = {message_id}
                       ORDER BY grouped_link.position, grouped_attachment.id
                   ) AS grouped
               ), '[]')"""


_ALBUM = _album_sql("m.id")
_REPLY_ALBUM = _album_sql("quoted.id")


@lru_cache(maxsize=32)
def message_select(where: str, *, chat_page: bool = False, pinned: bool = False, for_event: bool = False,
                   search_index: str = "") -> str:
    """First binding is always the viewer, except before personalized event fanout."""
    membership = "" if for_event else """
        JOIN chat_members viewer ON viewer.chat_id=m.chat_id AND viewer.user_id=?
          AND viewer.removed_at IS NULL AND viewer.trashed_at IS NULL AND m.id>viewer.history_after"""
    visible_quote = "" if for_event else "AND quoted.id>viewer.history_after"
    # With stale statistics SQLite may scan every chat in the requested ID range.
    index = "INDEXED BY idx_messages_chat_id" if chat_page else ""
    # Drive the pinned view from its small, ordered index even for very large histories.
    source = ("chat_pinned_messages pin CROSS JOIN messages m ON m.id=pin.message_id AND m.chat_id=pin.chat_id"
              if pinned else f"messages m {index}")
    source_columns = "pin.pinned_by, pin.pinned_at," if pinned else ""
    if search_index:
        if search_index not in ("message_search", "message_search_dirty"):
            raise ValueError("Unknown message search index")
        # The two search streams share the full viewer, reply and attachment
        # checks. Keep each stream in index order for SQLite's UNION ALL merge.
        source = f"{search_index} hit CROSS JOIN messages m ON m.id=hit.rowid"
        source_columns = "hit.rowid AS search_id,"
    return f"""
        SELECT m.*, {source_columns} u.username, u.display_name, u.avatar, u.bio, u.last_seen, u.platform_user_id AS sender_platform_user_id,
               EXISTS(SELECT 1 FROM user_presence_sessions presence WHERE presence.user_id = u.id AND presence.active_until > CAST(strftime('%s', 'now') AS INTEGER)) AS sender_online,
               a.original_name, a.content_type,
               a.size AS attachment_size, a.kind AS attachment_kind,
               a.width AS attachment_width, a.height AS attachment_height, a.spoiler AS attachment_spoiler,
               quoted.id AS visible_reply_id, quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
               quoted_sender.display_name AS reply_sender,
               quoted.attachment_id AS reply_attachment_id,
               quoted_attachment.original_name AS reply_original_name,
               quoted_attachment.content_type AS reply_content_type,
               quoted_attachment.size AS reply_attachment_size,
               quoted_attachment.kind AS reply_attachment_kind,
               quoted_attachment.width AS reply_attachment_width,
               quoted_attachment.height AS reply_attachment_height, quoted_attachment.spoiler AS reply_attachment_spoiler,
               forwarded_sender.display_name AS forwarded_sender,
               CASE WHEN m.forwarded_from_id IS NOT NULL AND m.deleted_at IS NULL AND forwarded.deleted_at IS NULL
                    AND EXISTS (
                        SELECT 1 FROM chats saved
                        JOIN chat_members origin ON origin.user_id = saved.saved_owner_id AND origin.chat_id = forwarded.chat_id
                        WHERE saved.id = m.chat_id AND saved.saved_owner_id = m.sender_id
                          AND origin.trashed_at IS NULL AND origin.removed_at IS NULL AND forwarded.id>origin.history_after
                    ) THEN forwarded.chat_id END AS saved_source_chat_id,
               CASE WHEN m.deleted_at IS NULL THEN {_ALBUM} ELSE '[]' END AS attachments_json,
               CASE WHEN quoted.id IS NOT NULL AND quoted.deleted_at IS NULL
                    THEN {_REPLY_ALBUM} ELSE '[]' END AS reply_attachments_json,
               COALESCE((SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id, 'display_name', reactor.display_name, 'avatar', reactor.avatar))
                         FROM message_reactions r JOIN users reactor ON reactor.id = r.user_id WHERE r.message_id = m.id), '[]') AS reactions_json
        FROM {source} {membership} JOIN users u ON u.id = m.sender_id
        LEFT JOIN attachments a ON a.id = m.attachment_id
        LEFT JOIN messages quoted ON quoted.id = m.reply_to_id AND quoted.chat_id=m.chat_id {visible_quote}
        LEFT JOIN users quoted_sender ON quoted_sender.id = quoted.sender_id
        LEFT JOIN attachments quoted_attachment ON quoted_attachment.id = quoted.attachment_id
        LEFT JOIN messages forwarded ON forwarded.id = m.forwarded_from_id
        LEFT JOIN users forwarded_sender ON forwarded_sender.id = forwarded.sender_id
        WHERE {where}
    """


def pinned_messages_for_chat(connection: sqlite3.Connection, chat_id: int, user_id: int) -> list[dict[str, Any]]:
    rows = connection.execute(
        message_select("pin.chat_id=? AND m.deleted_at IS NULL", pinned=True)
        + " ORDER BY pin.pinned_at DESC, pin.message_id DESC LIMIT 50", (user_id, chat_id),
    )
    return [serialize_message(row, user_id) | {"pinned_by": row["pinned_by"], "pinned_at": row["pinned_at"]}
            for row in rows]


def reply_error(connection: sqlite3.Connection, chat_id: int, reply_to_id: int | None, quote: str,
                *, user_id: int, missing: str) -> str | None:
    """Validate against the live parent while the caller holds the writer lock."""
    if reply_to_id is None:
        return "Для цитаты нужно исходное сообщение" if quote else None
    row = connection.execute(
        """SELECT m.body FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id
           WHERE m.id=? AND m.chat_id=? AND m.deleted_at IS NULL AND cm.user_id=?
             AND cm.removed_at IS NULL AND cm.trashed_at IS NULL AND m.id>cm.history_after""",
        (reply_to_id, chat_id, user_id),
    ).fetchone()
    if not row:
        return missing
    if len(quote) > MESSAGE_TEXT_MAX_CHARACTERS or (quote and not reply_quote_matches(row["body"], quote)):
        return "Цитата не совпадает с исходным сообщением"
    return None
