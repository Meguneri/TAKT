"""Bounded search pages with stable cursors and personal chat names."""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from flask import Flask, Response, jsonify, request

import takt_hero_packs
import takt_search
from takt_chat_access import request_supports_feeds, require_membership
from takt_chat_summaries import chat_summary_batch
from takt_message_content import message_links
from takt_message_rows import serialize_message


def register_search_routes(app: Flask, *, login_required, current_user_id, get_db, chat_for_user) -> None:
    @app.get("/api/search")
    @login_required
    def api_search() -> Response | tuple[Response, int]:
        user_id, query, connection = int(current_user_id()), request.args.get("q", "").strip(), get_db()
        sender = request.args.get("sender", "").strip().lstrip("@").casefold()
        kind = request.args.get("kind", "all")
        try:
            chat_id, before = int(request.args.get("chat_id", "0")), int(request.args.get("before", "0"))
            if any(not 0 <= value <= 9007199254740991 for value in (chat_id, before)) or len(query) > 200 or len(sender) > 80:
                raise ValueError
            if kind not in ("all", "media", "files", "audio", "links"):
                raise ValueError
            dates = []
            for key in ("from", "until"):
                value = request.args.get(key, "")
                if value and (not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", value) or not datetime.fromisoformat(value).tzinfo):
                    raise ValueError
                dates.append(value)
            if all(dates) and dates[0] >= dates[1]:
                raise ValueError
        except ValueError:
            return jsonify({"error": "Проверьте фильтры поиска"}), 400
        if chat_id and not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        if not query and not (sender or chat_id or any(dates) or kind != "all"):
            return jsonify({"query": query, "results": [], "next_before": None})
        normalized = takt_search.normalize(query)
        tokens = re.findall(r"[\w]+", normalized, re.UNICODE)
        where = ["m.deleted_at IS NULL"]
        parameters: list[Any] = [user_id]
        if not request_supports_feeds() and not chat_id:
            where.append("m.chat_id IN (SELECT id FROM chats WHERE feed_key IS NULL)")
        for condition, value in (
            ("m.chat_id = ?", chat_id), ("hit.rowid < ?" if normalized else "m.id < ?", before),
            ("julianday(m.created_at) >= julianday(?)", dates[0]), ("julianday(m.created_at) < julianday(?)", dates[1]),
        ):
            if value:
                where.append(condition)
                parameters.append(value)
        if kind in ("media", "files", "audio"):
            media_type = "(shared.content_type LIKE 'image/%' OR shared.content_type LIKE 'video/%')"
            if kind == "files":
                media_type = f"NOT {media_type}"
            elif kind == "audio":
                media_type = "shared.content_type LIKE 'audio/%'"
            condition = f"EXISTS (SELECT 1 FROM attachments shared WHERE (shared.id = m.attachment_id OR shared.id IN (SELECT attachment_id FROM message_attachments WHERE message_id = m.id)) AND {media_type})"
            if kind == "media":
                condition = f"({condition} OR substr(m.body, 1, 15) = '__TAKT_GIPHY__:' OR {takt_hero_packs.STICKER_SQL})"
            where.append(condition)
        elif kind == "links":
            where.append("(m.body LIKE '%.%' OR lower(m.body) LIKE '%http://%' OR lower(m.body) LIKE '%https://%') AND substr(m.body, 1, 15) != '__TAKT_GIPHY__:'")
        if sender:
            # Filter names before the 500-row scan window. SQLite lower() alone
            # does not cover Cyrillic or case folds that expand a character.
            where.append("m.sender_id IN (SELECT id FROM users WHERE instr(takt_search_casefold(username || ' ' || display_name), ?) > 0)")
            parameters.append(sender)
        if normalized:
            takt_search.refresh_batch(connection)
        sql, bindings = takt_search.page_query(" AND ".join(where), parameters, tokens or [normalized])
        rows = connection.execute(sql, bindings)
        # Stop stepping SQLite when a page is full. Only one extra result is
        # needed to distinguish a continuation from the end of the search.
        selected = []
        next_before = None
        for index, row in enumerate(rows, start=1):
            if _matches(row, kind, sender, normalized, tokens):
                selected.append(row)
            if len(selected) == 30 or index == 500:
                if rows.fetchone() is not None:
                    next_before = int(row["id"])
                break
        rows.close()
        titles = {}
        if selected:
            ids = sorted({int(row["chat_id"]) for row in selected})
            placeholders = ",".join("?" for _ in ids)
            # Supply the viewer's role in the same batch as the titles. Otherwise
            # chat_for_user has to fetch membership for every matching group.
            chats = connection.execute(f"""
                SELECT c.*, cm.role AS current_role, cm.history_after, cm.events_after
                FROM chats c JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=?
                WHERE cm.removed_at IS NULL AND cm.trashed_at IS NULL AND c.id IN ({placeholders})
            """, [user_id, *ids]).fetchall()
            summaries = chat_summary_batch(connection, chats, user_id)
            titles = {chat["id"]: chat_for_user(connection, chat, user_id, summaries)["title"] for chat in chats}
        results = [serialize_message(row, user_id) | {"score": 1, "chat_title": titles[row["chat_id"]]}
                   for row in selected if row["chat_id"] in titles]
        return jsonify({"query": query, "results": results, "next_before": next_before})


def _matches(row, kind: str, sender: str, normalized: str, tokens: list[str]) -> bool:
    if kind == "links" and not message_links(row["body"]):
        return False
    if sender and sender not in f"{row['username']} {row['display_name']}".casefold():
        return False
    if not normalized:
        return True
    album = row["attachments_json"]
    names = " ".join(str(item.get("name", "")) for item in json.loads(album)) if album and album != "[]" else ""
    haystack = takt_search.normalize(f"{row['body'] or ''} {row['transcript'] or ''} {row['original_name'] or ''} {names}")
    # Verify every term against the original message even for FTS candidates.
    return all(token in haystack for token in tokens) if tokens else normalized in haystack
