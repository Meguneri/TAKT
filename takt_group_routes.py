"""Group membership, moderation reports and invitations."""
from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from flask import Flask, Response, jsonify, request

from takt_chat_access import is_service_moderator, require_group_admin
from takt_chat_summaries import chat_for_user


def _membership(connection, chat_id, user_id):
    return connection.execute(
        """SELECT c.id, c.title, c.kind, c.feed_key, cm.role, cm.history_after, p.owner_id, p.approval_required, p.history
           FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
           LEFT JOIN group_policy p ON p.chat_id=c.id AND c.kind='group' AND c.feed_key IS NULL
           WHERE cm.chat_id=? AND cm.user_id=? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL""",
        (chat_id, user_id),
    ).fetchone()


def _revoke_issued_invites(connection, chat_id, user_id, now):
    connection.execute(
        """UPDATE chat_invites SET revoked_at=?, revoked_by=?
           WHERE chat_id=? AND created_by=? AND revoked_at IS NULL""",
        (now, user_id, chat_id, user_id),
    )
    connection.execute(
        """DELETE FROM group_join_requests WHERE chat_id=? AND token IN
           (SELECT token FROM chat_invites WHERE chat_id=? AND created_by=?)""", (chat_id, chat_id, user_id)
    )


def leave_admin_role(connection, chat_id, user_id, now, *, leaving):
    """Called under the writer lock, also for retirement and permanent trash removal."""
    successor = connection.execute(
        """SELECT user_id FROM chat_members WHERE chat_id=? AND user_id!=? AND role='admin'
           AND removed_at IS NULL AND trashed_at IS NULL ORDER BY rowid LIMIT 1""", (chat_id, user_id),
    ).fetchone()
    if not successor:
        if not leaving or connection.execute(
            "SELECT 1 FROM chat_members WHERE chat_id=? AND user_id!=? AND removed_at IS NULL LIMIT 1",
            (chat_id, user_id),
        ).fetchone():
            return False
        connection.execute("DELETE FROM group_policy WHERE chat_id=? AND owner_id=?", (chat_id, user_id))
    else:
        connection.execute("UPDATE group_policy SET owner_id=? WHERE chat_id=? AND owner_id=?",
                           (successor[0], chat_id, user_id))
    _revoke_issued_invites(connection, chat_id, user_id, now)
    return True


def _clear_composer(connection, chat_id, user_id):
    # A partially staged album must not complete after a new membership.
    # Published parts remain for idempotent retries and attachment references.
    connection.execute(
        """DELETE FROM media_group_parts WHERE sender_id=? AND chat_id=? AND NOT EXISTS
           (SELECT 1 FROM messages m WHERE m.sender_id=media_group_parts.sender_id
            AND m.client_id=media_group_parts.client_id)""", (user_id, chat_id)
    )
    for table in ("drafts", "chat_typing_state"):
        connection.execute(f"DELETE FROM {table} WHERE user_id=? AND chat_id=?", (user_id, chat_id))


def revoke_group_access(connection, chat_id, member_id, now):
    _clear_composer(connection, chat_id, member_id)
    for table in ("inbox_items", "chat_read_state", "chat_notification_settings", "group_join_requests"):
        connection.execute(f"DELETE FROM {table} WHERE user_id=? AND chat_id=?", (member_id, chat_id))
    connection.execute(
        """UPDATE push_deliveries SET status='skipped',lease_token=NULL,lease_until=0
           WHERE user_id=? AND status IN ('pending','leased')
             AND message_id IN (SELECT id FROM messages WHERE chat_id=?)""", (member_id, chat_id)
    )
    # Preserve the global cursor even if the removed member received the last event.
    payload = '{"action":"access-revoked"}'
    connection.execute(
        "UPDATE realtime_events SET kind='chat',payload=? WHERE user_id=? AND chat_id=?",
        (payload, member_id, chat_id),
    )
    connection.execute(
        "INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'chat',?,?)",
        (member_id, chat_id, payload, now),
    )


def _valid_invite(connection, token, now):
    return connection.execute(
        """SELECT i.chat_id, p.approval_required FROM chat_invites i
           JOIN group_policy p ON p.chat_id=i.chat_id
           JOIN chat_members issuer ON issuer.chat_id=i.chat_id AND issuer.user_id=i.created_by
           WHERE i.token=? AND i.revoked_at IS NULL AND i.expires_at>?
           AND issuer.role='admin' AND issuer.removed_at IS NULL""", (token, now)
    ).fetchone()


def _full(connection, chat_id):
    return connection.execute("SELECT COUNT(*) FROM chat_members WHERE chat_id=? AND removed_at IS NULL",
                              (chat_id,)).fetchone()[0] >= 100


def _excluded(connection, chat_id, user_id):
    return connection.execute("SELECT 1 FROM group_exclusions WHERE chat_id=? AND user_id=?",
                              (chat_id, user_id)).fetchone() is not None


def _admit(connection, chat_id, user_id, now, token=None):
    """An active membership, including its original history grant, is never reset by a retry."""
    current = connection.execute(
        "SELECT trashed_at FROM chat_members WHERE chat_id=? AND user_id=? AND removed_at IS NULL",
        (chat_id, user_id),
    ).fetchone()
    if current:
        if token and current["trashed_at"]:
            connection.execute("UPDATE chat_members SET trashed_at=NULL WHERE chat_id=? AND user_id=?",
                               (chat_id, user_id))
        return False
    if _full(connection, chat_id):
        return None
    connection.execute(
        """INSERT INTO chat_members(chat_id,user_id,role,joined_at,history_after,events_after)
           SELECT p.chat_id, ?, 'member', ?,
             CASE WHEN p.history='from_join' THEN COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=p.chat_id),0)
                  ELSE 0 END, COALESCE((SELECT MAX(id) FROM realtime_events),0)
           FROM group_policy p WHERE p.chat_id=?
           ON CONFLICT(chat_id,user_id) DO UPDATE SET
               role=CASE WHEN chat_members.role='restricted' THEN 'restricted' ELSE 'member' END,
               joined_at=excluded.joined_at,
               history_after=excluded.history_after,events_after=excluded.events_after,trashed_at=NULL,removed_at=NULL""",
        (user_id, now, chat_id),
    )
    connection.execute("DELETE FROM group_join_requests WHERE chat_id=? AND user_id=?", (chat_id, user_id))
    if token:
        connection.execute("UPDATE chat_invites SET use_count=use_count+1 WHERE token=?", (token,))
    else:
        connection.execute("DELETE FROM group_exclusions WHERE chat_id=? AND user_id=?", (chat_id, user_id))
    return True


def register_group_routes(
    app: Flask, *, login_required, csrf_required, current_user_id, get_db, utc_now, emit_chat_event, normalize_username,
) -> None:
    def group_members_payload(connection: sqlite3.Connection, chat_id: int, user_id: int) -> tuple[dict[str, Any] | None, int]:
        membership = _membership(connection, chat_id, user_id)
        if not membership:
            return None, 404
        chat = {key: membership[key] for key in ("id", "title", "kind")}
        members = connection.execute(
            """
            SELECT users.id, users.username, users.display_name, users.avatar, chat_members.role, chat_members.joined_at
            FROM chat_members JOIN users ON users.id = chat_members.user_id
            WHERE chat_members.chat_id = ? AND chat_members.removed_at IS NULL
            ORDER BY chat_members.role = 'admin' DESC, users.display_name
            """, (chat_id,),
        ).fetchall()
        result = {"chat": chat, "current_role": membership["role"], "members": [dict(member) for member in members]}
        if membership["owner_id"]:
            result["group_policy"] = {
                "owner_id": membership["owner_id"], "history": membership["history"],
                "approval_required": bool(membership["approval_required"]),
            }
        return result, 200

    def members_response(connection, chat_id, user_id):
        if not connection.in_transaction:
            connection.execute("BEGIN")
        payload, status = group_members_payload(connection, chat_id, user_id)
        return (jsonify(payload), status) if payload else (jsonify({"error": "Диалог не найден"}), status)

    def notify_moderators(connection, chat_id, now):
        connection.execute(
            """INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at)
               SELECT user_id,chat_id,'chat','{"action":"group-requests"}',? FROM chat_members
               WHERE chat_id=? AND role='admin' AND removed_at IS NULL AND trashed_at IS NULL""",
            (now, chat_id),
        )

    @app.get("/api/chats/<int:chat_id>/members")
    @login_required
    def api_chat_members(chat_id: int) -> Response | tuple[Response, int]:
        return members_response(get_db(), chat_id, int(current_user_id()))

    @app.patch("/api/chats/<int:chat_id>/group-policy")
    @login_required
    @csrf_required
    def api_group_policy(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True)
        connection.execute("BEGIN IMMEDIATE")
        actor = _membership(connection, chat_id, user_id)
        if not actor or actor["owner_id"] != user_id or actor["role"] != "admin":
            return jsonify({"error": "Настраивать вступление может только владелец группы"}), 403
        if not isinstance(payload, dict) or not payload or payload.keys() - {"approval_required", "history"}:
            return jsonify({"error": "Проверьте настройки группы"}), 400
        approval = payload.get("approval_required", bool(actor["approval_required"]))
        history = payload.get("history", actor["history"])
        if not isinstance(approval, bool) or history not in ("full", "from_join"):
            return jsonify({"error": "Проверьте настройки группы"}), 400
        connection.execute("UPDATE group_policy SET approval_required=?,history=? WHERE chat_id=?",
                           (approval, history, chat_id))
        emit_chat_event(connection, chat_id, "chat", {"action": "group-policy"})
        connection.commit()
        return members_response(connection, chat_id, user_id)

    @app.post("/api/chats/<int:chat_id>/transfer")
    @login_required
    @csrf_required
    def api_transfer_group(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True)
        connection.execute("BEGIN IMMEDIATE")
        actor = _membership(connection, chat_id, user_id)
        if not actor or actor["owner_id"] != user_id or actor["role"] != "admin":
            return jsonify({"error": "Передать группу может только владелец"}), 403
        target_id = payload.get("user_id") if isinstance(payload, dict) else None
        if type(target_id) is not int or not 0 < target_id <= 9007199254740991 or target_id == user_id:
            return jsonify({"error": "Выберите другого участника"}), 400
        target = _membership(connection, chat_id, target_id)
        if not target:
            return jsonify({"error": "Участник не найден"}), 404
        if target["role"] == "restricted":
            return jsonify({"error": "Сначала снимите ограничение участника"}), 409
        connection.execute("UPDATE chat_members SET role='admin' WHERE chat_id=? AND user_id=?", (chat_id, target_id))
        connection.execute("UPDATE group_policy SET owner_id=? WHERE chat_id=?", (target_id, chat_id))
        emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        connection.commit()
        return members_response(connection, chat_id, user_id)

    @app.post("/api/chats/<int:chat_id>/members")
    @login_required
    @csrf_required
    def api_add_chat_member(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True)
        connection.execute("BEGIN IMMEDIATE")
        actor = _membership(connection, chat_id, user_id)
        if not actor or not actor["owner_id"] or actor["role"] != "admin":
            return jsonify({"error": "Добавлять участников может администратор группы"}), 403
        username = normalize_username(str(payload.get("username", ""))) if isinstance(payload, dict) else ""
        member = connection.execute(
            """SELECT id FROM users WHERE username=? AND NOT EXISTS
               (SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)""", (username,)
        ).fetchone()
        if not member:
            return jsonify({"error": "Пользователь не найден"}), 404
        admitted = _admit(connection, chat_id, member["id"], utc_now())
        if admitted is None:
            return jsonify({"error": "В группе уже 100 участников"}), 409
        if admitted:
            emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        connection.commit()
        return members_response(connection, chat_id, user_id)

    @app.patch("/api/chats/<int:chat_id>/members/<int:member_id>")
    @login_required
    @csrf_required
    def api_update_chat_member(chat_id: int, member_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True)
        connection.execute("BEGIN IMMEDIATE")
        actor = _membership(connection, chat_id, user_id)
        if not actor or not actor["owner_id"] or actor["role"] != "admin":
            return jsonify({"error": "Изменять роли может администратор группы"}), 403
        role = payload.get("role") if isinstance(payload, dict) else None
        if role not in ("admin", "member", "restricted"):
            return jsonify({"error": "Неизвестная роль"}), 400
        if member_id == actor["owner_id"] and member_id != user_id:
            return jsonify({"error": "Роль владельца защищена"}), 403
        if member_id == actor["owner_id"] and role != "admin":
            return jsonify({"error": "Сначала передайте группу другому участнику"}), 409
        target = connection.execute(
            "SELECT role FROM chat_members WHERE chat_id=? AND user_id=? AND removed_at IS NULL", (chat_id, member_id)
        ).fetchone()
        if not target:
            return jsonify({"error": "Участник не найден"}), 404
        if target["role"] == "admin" and role != "admin":
            if not leave_admin_role(connection, chat_id, member_id, utc_now(), leaving=False):
                return jsonify({"error": "Назначьте другого администратора перед понижением роли"}), 409
        if target["role"] != role:
            connection.execute("UPDATE chat_members SET role=? WHERE chat_id=? AND user_id=?", (role, chat_id, member_id))
            if role == "restricted":
                _clear_composer(connection, chat_id, member_id)
            emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        connection.commit()
        return members_response(connection, chat_id, user_id)

    @app.delete("/api/chats/<int:chat_id>/members/<int:member_id>")
    @login_required
    @csrf_required
    def api_remove_chat_member(chat_id: int, member_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        actor = _membership(connection, chat_id, user_id)
        # A group without an admin on 0.8.209 has no policy to migrate.
        # Its members may still leave, without inheriting management rights.
        if not actor or actor["kind"] != "group" or actor["feed_key"] is not None:
            return jsonify({"error": "Группа не найдена"}), 404
        if member_id != user_id and (not actor["owner_id"] or actor["role"] != "admin" or actor["owner_id"] == member_id):
            return jsonify({"error": "Нельзя удалить этого участника"}), 403
        target = connection.execute(
            "SELECT role FROM chat_members WHERE chat_id=? AND user_id=? AND removed_at IS NULL", (chat_id, member_id)
        ).fetchone()
        if not target:
            return jsonify({"error": "Участник не найден"}), 404
        now = utc_now()
        if target["role"] == "admin" and not leave_admin_role(connection, chat_id, member_id, now, leaving=True):
            return jsonify({"error": "Перед выходом назначьте другого администратора"}), 409
        if member_id != user_id:
            connection.execute("INSERT OR IGNORE INTO group_exclusions(chat_id,user_id) VALUES(?,?)", (chat_id, member_id))
        revoke_group_access(connection, chat_id, member_id, now)
        if member_id == user_id and target["role"] == "restricted":
            # Voluntary exit and invite re-entry cannot lift an enforced restriction.
            connection.execute("UPDATE chat_members SET removed_at=? WHERE chat_id=? AND user_id=?",
                               (now, chat_id, member_id))
        else:
            connection.execute("DELETE FROM chat_members WHERE chat_id=? AND user_id=?", (chat_id, member_id))
        emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        connection.commit()
        return jsonify({"ok": True, "left": member_id == user_id})

    @app.get("/api/chats/<int:chat_id>/moderation")
    @login_required
    def api_chat_moderation(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN")
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Очередь доступна администраторам группы"}), 403
        reports = connection.execute(
            """
            SELECT report.id, report.message_id, report.message_excerpt, report.reason,
                   report.details, report.status, report.created_at,
                   reporter.display_name AS reporter_name, reporter.username AS reporter_username,
                   subject.display_name AS subject_name, subject.username AS subject_username,
                   message.deleted_at AS message_deleted_at
            FROM abuse_reports report
            JOIN users reporter ON reporter.id = report.reporter_id
            LEFT JOIN users subject ON subject.id = report.subject_user_id
            LEFT JOIN messages message ON message.id = report.message_id
            JOIN chat_members reviewer ON reviewer.chat_id=report.chat_id AND reviewer.user_id=?
            WHERE report.chat_id = ? AND report.status = 'open' AND report.message_id>reviewer.history_after
            ORDER BY report.created_at, report.id LIMIT 100
            """,
            (user_id, chat_id),
        ).fetchall()
        invites = connection.execute(
            """
            SELECT invite.token, invite.expires_at, invite.created_at, invite.revoked_at,
                   invite.use_count, creator.display_name AS creator_name
            FROM chat_invites invite JOIN users creator ON creator.id = invite.created_by
            WHERE invite.chat_id = ?
            ORDER BY invite.created_at DESC LIMIT 30
            """,
            (chat_id,),
        ).fetchall()
        waiting = connection.execute(
            """SELECT r.id,r.user_id,u.username,u.display_name,u.avatar,r.created_at
               FROM group_join_requests r JOIN users u ON u.id=r.user_id
               JOIN chat_invites i ON i.token=r.token AND i.chat_id=r.chat_id
               WHERE r.chat_id=? AND i.expires_at>? AND i.revoked_at IS NULL
               ORDER BY r.id LIMIT 100""", (chat_id, utc_now())
        ).fetchall()
        return jsonify({
            "requests": [dict(row) for row in waiting],
            "reports": [dict(item) for item in reports],
            "invites": [dict(item) | {"url": f"/#invite={item['token']}"} for item in invites],
        })

    @app.get("/api/reports")
    @login_required
    def api_own_reports() -> Response:
        before = max(0, request.args.get("before", 0, type=int))
        rows = get_db().execute(
            """SELECT id, chat_id, message_id, reason, status, resolution, created_at, reviewed_at
               FROM abuse_reports WHERE reporter_id = ? AND (? = 0 OR id < ?) ORDER BY id DESC LIMIT 101""",
            (int(current_user_id()), before, before),
        ).fetchall()
        return jsonify({"reports": [dict(row) for row in rows[:100]],
                        "next_before": int(rows[99]["id"]) if len(rows) > 100 else None})

    @app.get("/api/moderation/reports")
    @login_required
    def api_service_reports() -> Response | tuple[Response, int]:
        if not is_service_moderator(int(current_user_id())):
            return jsonify({"error": "Очередь доступна модераторам сервиса"}), 403
        status = request.args.get("status", "open")
        if status not in {"open", "dismissed", "actioned"}:
            return jsonify({"error": "Неизвестный статус"}), 400
        after = max(0, request.args.get("after", 0, type=int))
        rows = get_db().execute(
            """SELECT report.id, report.chat_id, report.message_id, report.message_excerpt,
                      report.reason, report.details, report.status, report.resolution,
                      report.created_at, report.reviewed_at, chats.kind AS chat_kind,
                      reporter.display_name AS reporter_name, reporter.username AS reporter_username,
                      subject.display_name AS subject_name, subject.username AS subject_username,
                      message.deleted_at AS message_deleted_at
               FROM abuse_reports report JOIN chats ON chats.id = report.chat_id
               JOIN users reporter ON reporter.id = report.reporter_id
               LEFT JOIN users subject ON subject.id = report.subject_user_id
               LEFT JOIN messages message ON message.id = report.message_id
               WHERE report.status = ? AND report.id > ? ORDER BY report.id LIMIT 101""",
            (status, after),
        ).fetchall()
        return jsonify({"reports": [dict(row) for row in rows[:100]],
                        "next_after": int(rows[99]["id"]) if len(rows) > 100 else None})

    @app.patch("/api/reports/<int:report_id>")
    @login_required
    @csrf_required
    def api_review_report(report_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        report = connection.execute(
            "SELECT id, chat_id, message_id, status, reporter_id FROM abuse_reports WHERE id = ?", (report_id,)
        ).fetchone()
        if not report or not (is_service_moderator(user_id) or connection.execute(
            """SELECT 1 FROM chat_members cm JOIN group_policy p ON p.chat_id=cm.chat_id
               WHERE cm.chat_id=? AND cm.user_id=? AND cm.role='admin' AND cm.trashed_at IS NULL
                 AND cm.removed_at IS NULL AND cm.history_after<?""", (report["chat_id"], user_id, report["message_id"])
        ).fetchone()):
            return jsonify({"error": "Жалоба не найдена"}), 404
        if report["status"] != "open":
            return jsonify({"error": "Жалоба уже рассмотрена"}), 409
        action = str((request.get_json(silent=True) or {}).get("action", "")).strip()
        if action not in {"dismiss", "remove_message"}:
            return jsonify({"error": "Неизвестное решение"}), 400
        reviewed_at = utc_now()
        status, resolution = "dismissed", "no_violation"
        if action == "remove_message" and report["message_id"]:
            message = connection.execute(
                "SELECT id, chat_id, deleted_at FROM messages WHERE id = ? AND chat_id = ?",
                (int(report["message_id"]), int(report["chat_id"])),
            ).fetchone()
            if message and not message["deleted_at"]:
                connection.execute(
                    "UPDATE messages SET body = '', transcript = '', deleted_at = ?, edited_at = NULL WHERE id = ?",
                    (reviewed_at, int(message["id"])),
                )
                connection.execute("DELETE FROM message_reactions WHERE message_id = ?", (int(message["id"]),))
                connection.execute("DELETE FROM chat_pinned_messages WHERE message_id = ?", (int(message["id"]),))
                connection.execute(
                    "UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?",
                    (int(message["id"]),),
                )
                emit_chat_event(
                    connection, int(report["chat_id"]), "chat",
                    {"action": "message-deleted", "message_id": int(message["id"]), "moderated": True}, user_id,
                )
            status, resolution = "actioned", "message_removed"
        connection.execute(
            """
            UPDATE abuse_reports SET status = ?, reviewed_by = ?, reviewed_at = ?, resolution = ?
            WHERE id = ? AND status = 'open'
            """,
            (status, user_id, reviewed_at, resolution, report_id),
        )
        connection.execute("INSERT INTO moderation_audit(report_id, actor_id, action, created_at) VALUES (?, ?, ?, ?)",
                           (report_id, user_id, action, reviewed_at))
        connection.execute("INSERT INTO realtime_events(user_id, kind, payload, created_at) VALUES (?, 'chat', ?, ?)",
                           (report["reporter_id"], json.dumps({"action": "report-reviewed", "report_id": report_id, "status": status}), reviewed_at))
        connection.commit()
        return jsonify({"ok": True, "report_id": report_id, "status": status, "resolution": resolution})

    @app.post("/api/chats/<int:chat_id>/invites")
    @login_required
    @csrf_required
    def api_create_invite(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Создать приглашение может администратор группы"}), 403
        token = uuid.uuid4().hex
        expires_at = (datetime.now(UTC) + timedelta(days=7)).isoformat(timespec="seconds")
        connection.execute("INSERT INTO chat_invites (token, chat_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", (token, chat_id, user_id, expires_at, utc_now()))
        connection.commit()
        return jsonify({"token": token, "url": f"/#invite={token}", "expires_at": expires_at}), 201

    @app.delete("/api/chats/<int:chat_id>/invites/<token>")
    @login_required
    @csrf_required
    def api_revoke_invite(chat_id: int, token: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Отозвать приглашение может администратор группы"}), 403
        cursor = connection.execute(
            """
            UPDATE chat_invites SET revoked_at = COALESCE(revoked_at, ?), revoked_by = COALESCE(revoked_by, ?)
            WHERE token = ? AND chat_id = ?
            """,
            (utc_now(), user_id, token, chat_id),
        )
        if not cursor.rowcount:
            return jsonify({"error": "Приглашение не найдено"}), 404
        connection.execute("DELETE FROM group_join_requests WHERE token=? AND chat_id=?", (token, chat_id))
        notify_moderators(connection, chat_id, utc_now())
        connection.commit()
        return jsonify({"ok": True, "token": token})

    @app.post("/api/invites/<token>/join")
    @login_required
    @csrf_required
    def api_join_invite(token: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        now = utc_now()
        invite = _valid_invite(connection, token, now)
        if not invite:
            return jsonify({"error": "Приглашение недействительно или устарело"}), 404
        chat_id = int(invite["chat_id"])
        if _excluded(connection, chat_id, user_id):
            return jsonify({"error": "После исключения вернуть вас в группу может администратор"}), 403
        if invite["approval_required"] and not connection.execute(
            "SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=? AND removed_at IS NULL", (chat_id, user_id)
        ).fetchone():
            if _full(connection, chat_id):
                return jsonify({"error": "В группе уже 100 участников"}), 409
            connection.execute(
                """DELETE FROM group_join_requests WHERE chat_id=? AND token IN
                   (SELECT token FROM chat_invites WHERE chat_id=? AND (expires_at<=? OR revoked_at IS NOT NULL))""",
                (chat_id, chat_id, now),
            )
            if not connection.execute("SELECT 1 FROM group_join_requests WHERE chat_id=? AND user_id=?",
                                      (chat_id, user_id)).fetchone():
                if connection.execute("SELECT COUNT(*) FROM group_join_requests WHERE chat_id=?",
                                      (chat_id,)).fetchone()[0] >= 100:
                    return jsonify({"error": "Очередь заявок заполнена. Попробуйте позже"}), 409
                connection.execute(
                    "INSERT INTO group_join_requests(chat_id,user_id,token,created_at) VALUES(?,?,?,?)",
                    (chat_id, user_id, token, now),
                )
                notify_moderators(connection, chat_id, now)
            connection.commit()
            # 0.8.209 treats any 2xx as admission and opens chat.id. Its
            # existing error handler displays the status without opening a chat.
            features = {tag.strip().casefold() for tag in request.headers.get("X-Takt-Features", "").split(",")}
            if "feeds-v1" in features and "group-policy-v1" not in features:
                return jsonify({"code": "GROUP_REQUEST_PENDING",
                                "error": "Заявка отправлена. Группа появится после одобрения."}), 409
            return jsonify({"pending": True}), 202
        admitted = _admit(connection, chat_id, user_id, now, token)
        if admitted is None:
            return jsonify({"error": "В группе уже 100 участников"}), 409
        if admitted:
            emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        chat = connection.execute("SELECT * FROM chats WHERE id=?", (chat_id,)).fetchone()
        result = chat_for_user(connection, chat, user_id)
        connection.commit()
        return jsonify({"chat": result})

    @app.patch("/api/chats/<int:chat_id>/requests/<int:request_id>")
    @login_required
    @csrf_required
    def api_decide_join(chat_id: int, request_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True)
        connection.execute("BEGIN IMMEDIATE")
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Рассматривать заявки может администратор группы"}), 403
        action = payload.get("action") if isinstance(payload, dict) else None
        if action not in ("approve", "decline"):
            return jsonify({"error": "Неизвестное решение"}), 400
        now = utc_now()
        pending = connection.execute(
            """SELECT r.user_id,r.token FROM group_join_requests r WHERE r.id=? AND r.chat_id=?
               AND NOT EXISTS (SELECT 1 FROM account_security s WHERE s.user_id=r.user_id AND s.deleted_at IS NOT NULL)""",
            (request_id, chat_id),
        ).fetchone()
        invite = _valid_invite(connection, pending["token"], now) if pending else None
        if not invite or invite["chat_id"] != chat_id or _excluded(connection, chat_id, pending["user_id"]):
            return jsonify({"error": "Заявка больше недоступна"}), 404
        if action == "approve":
            admitted = _admit(connection, chat_id, pending["user_id"], now, pending["token"])
            if admitted is None:
                return jsonify({"error": "В группе уже 100 участников"}), 409
            if admitted:
                emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        connection.execute("DELETE FROM group_join_requests WHERE id=?", (request_id,))
        notify_moderators(connection, chat_id, now)
        connection.commit()
        return jsonify({"ok": True})
