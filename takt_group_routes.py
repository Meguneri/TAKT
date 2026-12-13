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
        """SELECT c.id, c.title, c.kind, cm.role
           FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
           WHERE cm.chat_id=? AND cm.user_id=? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL""",
        (chat_id, user_id),
    ).fetchone()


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
        return {"chat": chat, "current_role": membership["role"], "members": [dict(member) for member in members]}, 200

    @app.get("/api/chats/<int:chat_id>/members")
    @login_required
    def api_chat_members(chat_id: int) -> Response | tuple[Response, int]:
        payload, status = group_members_payload(get_db(), chat_id, int(current_user_id()))
        return (jsonify(payload), status) if payload else (jsonify({"error": "Диалог не найден"}), status)

    @app.post("/api/chats/<int:chat_id>/members")
    @login_required
    @csrf_required
    def api_add_chat_member(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Добавлять участников может администратор группы"}), 403
        username = normalize_username(str((request.get_json(silent=True) or {}).get("username", "")))
        member = connection.execute("SELECT id FROM users WHERE username = ? AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)", (username,)).fetchone()
        if not member:
            return jsonify({"error": "Пользователь не найден"}), 404
        count = connection.execute("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL", (chat_id,)).fetchone()["total"]
        if count >= 100:
            return jsonify({"error": "В группе уже 100 участников"}), 409
        connection.execute(
            """INSERT INTO chat_members (chat_id, user_id, role, joined_at, trashed_at, removed_at)
               VALUES (?, ?, 'member', ?, NULL, NULL)
               ON CONFLICT(chat_id, user_id) DO UPDATE SET role = 'member', joined_at = excluded.joined_at,
                 trashed_at = NULL, removed_at = NULL""",
            (chat_id, int(member["id"]), utc_now()),
        )
        connection.commit()
        payload, _ = group_members_payload(connection, chat_id, user_id)
        return jsonify(payload)

    @app.patch("/api/chats/<int:chat_id>/members/<int:member_id>")
    @login_required
    @csrf_required
    def api_update_chat_member(chat_id: int, member_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        actor = _membership(connection, chat_id, user_id)
        if not actor or actor["role"] != "admin":
            return jsonify({"error": "Изменять роли может администратор группы"}), 403
        role = str((request.get_json(silent=True) or {}).get("role", ""))
        if role not in {"admin", "member"}:
            return jsonify({"error": "Неизвестная роль"}), 400
        if member_id == user_id and role != "admin":
            admins = connection.execute("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin' AND removed_at IS NULL", (chat_id,)).fetchone()["total"]
            if admins <= 1:
                return jsonify({"error": "Назначьте другого администратора перед понижением роли"}), 409
        cursor = connection.execute("UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?", (role, chat_id, member_id))
        if not cursor.rowcount:
            return jsonify({"error": "Участник не найден"}), 404
        connection.commit()
        payload, _ = group_members_payload(connection, chat_id, user_id)
        return jsonify(payload)

    @app.delete("/api/chats/<int:chat_id>/members/<int:member_id>")
    @login_required
    @csrf_required
    def api_remove_chat_member(chat_id: int, member_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        actor = _membership(connection, chat_id, user_id)
        if not actor or actor["kind"] != "group":
            return jsonify({"error": "Группа не найдена"}), 404
        if member_id != user_id and actor["role"] != "admin":
            return jsonify({"error": "Удалять участников может администратор группы"}), 403
        target = connection.execute("SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ? AND removed_at IS NULL", (chat_id, member_id)).fetchone()
        if not target:
            return jsonify({"error": "Участник не найден"}), 404
        if target["role"] == "admin":
            admins = connection.execute("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin' AND removed_at IS NULL", (chat_id,)).fetchone()["total"]
            members = connection.execute("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL", (chat_id,)).fetchone()["total"]
            if admins <= 1 and members > 1:
                return jsonify({"error": "Перед выходом назначьте другого администратора"}), 409
        for table in ("drafts", "inbox_items", "chat_read_state"):
            connection.execute(f"DELETE FROM {table} WHERE user_id = ? AND chat_id = ?", (member_id, chat_id))
        connection.execute("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?", (chat_id, member_id))
        connection.execute("DELETE FROM realtime_events WHERE user_id = ? AND chat_id = ?", (member_id, chat_id))
        connection.execute(
            "INSERT INTO realtime_events(user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'chat', ?, ?)",
            (member_id, chat_id, '{"action":"access-revoked"}', utc_now()),
        )
        connection.commit()
        return jsonify({"ok": True, "left": member_id == user_id})

    @app.get("/api/chats/<int:chat_id>/moderation")
    @login_required
    def api_chat_moderation(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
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
            WHERE report.chat_id = ? AND report.status = 'open'
            ORDER BY report.created_at, report.id LIMIT 100
            """,
            (chat_id,),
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
        return jsonify({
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
        if not report or not (is_service_moderator(user_id) or require_group_admin(connection, int(report["chat_id"]), user_id)):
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
        if not require_group_admin(connection, chat_id, user_id):
            return jsonify({"error": "Отозвать приглашение может администратор группы"}), 403
        cursor = connection.execute(
            """
            UPDATE chat_invites SET revoked_at = COALESCE(revoked_at, ?), revoked_by = COALESCE(revoked_by, ?)
            WHERE token = ? AND chat_id = ?
            """,
            (utc_now(), user_id, token, chat_id),
        )
        connection.commit()
        if not cursor.rowcount:
            return jsonify({"error": "Приглашение не найдено"}), 404
        return jsonify({"ok": True, "token": token})

    @app.post("/api/invites/<token>/join")
    @login_required
    @csrf_required
    def api_join_invite(token: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        invite = connection.execute("SELECT chat_id, expires_at, revoked_at FROM chat_invites WHERE token = ?", (token,)).fetchone()
        if not invite or invite["revoked_at"] or invite["expires_at"] < utc_now():
            return jsonify({"error": "Приглашение недействительно или устарело"}), 404
        count = connection.execute("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?", (invite["chat_id"],)).fetchone()["total"]
        if count >= 100:
            return jsonify({"error": "В группе уже 100 участников"}), 409
        connection.execute("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", (int(invite["chat_id"]), user_id, utc_now()))
        connection.execute("UPDATE chat_invites SET use_count = use_count + 1 WHERE token = ?", (token,))
        connection.commit()
        chat = connection.execute("SELECT * FROM chats WHERE id = ?", (invite["chat_id"],)).fetchone()
        return jsonify({"chat": chat_for_user(connection, chat, user_id)})
