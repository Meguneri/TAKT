"""Shared chat access checks. Callers control the transaction and response order."""
from __future__ import annotations

import sqlite3
from datetime import UTC, datetime

from flask import Response, current_app, jsonify, request
import takt_admin


def require_membership(connection: sqlite3.Connection, chat_id: int, user_id: int) -> bool:
    return connection.execute(
        "SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ? AND trashed_at IS NULL AND removed_at IS NULL", (chat_id, user_id)
    ).fetchone() is not None


def require_write(connection: sqlite3.Connection, chat_id: int, user_id: int) -> bool:
    return connection.execute(
        """SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=? AND role!='restricted'
           AND trashed_at IS NULL AND removed_at IS NULL""", (chat_id, user_id)
    ).fetchone() is not None


def restricted_response() -> tuple[Response, int]:
    return jsonify({"error": "В этой группе вам доступно только чтение", "code": "CHAT_RESTRICTED"}), 403


def membership_write_denial(member, *, allow_restricted=False):
    """Match the admission captured by a queued write, including version zero.

    Older clients omit the parameter. Authoritative callers pass a membership
    read inside the same writer transaction as the mutation.
    """
    versions = request.args.getlist("events_after")
    if versions:
        raw = versions[0]
        if (len(versions) != 1 or not 1 <= len(raw) <= 16 or not raw.isascii()
                or not raw.isdecimal() or int(raw) >= 2**53):
            return jsonify({"error": "Некорректная версия участия", "code": "INVALID_EVENTS_AFTER"}), 400
        if int(raw) != member["events_after"]:
            return jsonify({"error": "Вы вступили в группу заново. Откройте её ещё раз.",
                            "code": "CHAT_MEMBERSHIP_CHANGED"}), 409
    if not allow_restricted and member["role"] == "restricted":
        return restricted_response()
    return None


def write_denial(connection, chat_id, user_id, missing="Диалог не найден", *, allow_restricted=False):
    member = connection.execute(
        """SELECT role, events_after FROM chat_members WHERE chat_id=? AND user_id=?
           AND trashed_at IS NULL AND removed_at IS NULL""", (chat_id, user_id)
    ).fetchone()
    if not member:
        return jsonify({"error": missing}), 404
    return membership_write_denial(member, allow_restricted=allow_restricted)


def require_group_admin(connection: sqlite3.Connection, chat_id: int, user_id: int) -> bool:
    return connection.execute(
        """
        SELECT 1 FROM chat_members members JOIN chats ON chats.id = members.chat_id
        WHERE members.chat_id = ? AND members.user_id = ? AND members.role = 'admin'
          AND members.trashed_at IS NULL AND members.removed_at IS NULL AND chats.kind = 'group' AND chats.feed_key IS NULL
        """,
        (chat_id, user_id),
    ).fetchone() is not None


def is_service_moderator(user_id: int) -> bool:
    # Stable numeric IDs avoid privilege transfer when a username changes or is reused.
    allowed = str(current_app.config.get("SERVICE_MODERATOR_IDS", ""))
    return takt_admin.is_admin(user_id) or str(int(user_id)) in {item.strip() for item in allowed.split(",") if item.strip().isdigit()}


def block_state(connection: sqlite3.Connection, user_id: int, peer_id: int) -> dict[str, bool]:
    rows = connection.execute(
        "SELECT blocker_id, blocked_id FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)",
        (user_id, peer_id, peer_id, user_id),
    ).fetchall()
    return {
        "blocked_by_me": any(int(row["blocker_id"]) == user_id for row in rows),
        "blocked_me": any(int(row["blocker_id"]) == peer_id for row in rows),
    }


def _direct_chat_policy(connection: sqlite3.Connection, chat_id: int, user_id: int) -> sqlite3.Row | None:
    # A single statement keeps the peer, deletion state and both directions of
    # blocking in one SQLite snapshot. Retired accounts still take precedence.
    return connection.execute(
        """
        SELECT peer.user_id,
               EXISTS(SELECT 1 FROM chat_members m JOIN account_security s ON s.user_id=m.user_id
                      WHERE m.chat_id=c.id AND m.user_id!=:me AND s.deleted_at IS NOT NULL) AS deleted,
               EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=:me AND b.blocked_id=peer.user_id) AS blocked_by_me,
               EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=peer.user_id AND b.blocked_id=:me) AS blocked_me
        FROM chats c LEFT JOIN chat_members peer
          ON peer.chat_id=c.id AND peer.user_id!=:me AND peer.removed_at IS NULL
        WHERE c.id=:chat AND c.kind='direct' LIMIT 1
        """, {"me": user_id, "chat": chat_id},
    ).fetchone()


def direct_chat_block(connection: sqlite3.Connection, chat_id: int, user_id: int) -> dict[str, bool] | None:
    policy = _direct_chat_policy(connection, chat_id, user_id)
    if not policy or policy["user_id"] is None:
        return None
    return {"blocked_by_me": bool(policy["blocked_by_me"]), "blocked_me": bool(policy["blocked_me"])}


def blocked_response(connection: sqlite3.Connection, chat_id: int, user_id: int) -> tuple[Response, int] | None:
    policy = _direct_chat_policy(connection, chat_id, user_id)
    if not policy:
        return None
    if policy["deleted"]:
        return jsonify({"error": "Собеседник удалил аккаунт", "code": "ACCOUNT_DELETED"}), 409
    if policy["blocked_by_me"] or policy["blocked_me"]:
        return jsonify({"error": "Переписка недоступна из-за блокировки", "code": "USER_BLOCKED",
                        "blocked_by_me": bool(policy["blocked_by_me"]), "blocked_me": bool(policy["blocked_me"])}), 409
    return None


def feed_write_response(connection: sqlite3.Connection, chat_id: int) -> tuple[Response, int] | None:
    if connection.execute("SELECT 1 FROM chats WHERE id = ? AND feed_key IS NOT NULL", (chat_id,)).fetchone():
        return jsonify({"error": "В этой ленте публикует только бот", "code": "FEED_READ_ONLY"}), 403
    return None


def request_supports_feeds() -> bool:
    return any(token.strip().casefold() == "feeds-v1" for token in request.headers.get("X-Takt-Features", "").split(","))


def user_is_online(connection: sqlite3.Connection, user_id: int) -> bool:
    now = int(datetime.now(UTC).timestamp())
    return connection.execute(
        "SELECT 1 FROM user_presence_sessions WHERE user_id = ? AND active_until > ? LIMIT 1",
        (user_id, now),
    ).fetchone() is not None
