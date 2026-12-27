import hashlib
import re
import uuid
from pathlib import Path

from flask import Flask, Response, current_app, jsonify, make_response, request, send_file
from werkzeug.utils import secure_filename

from takt_chat_access import write_denial
from takt_message_rows import reply_error
from takt_media import (
    MAX_PREVIEW_BYTES,
    attachment_playback,
    attachment_preview,
    detected_image_metadata,
    store_uploaded_preview,
    video_playback_options,
    video_playback_status,
    voice_playback,
    warm_attachment_previews,
    warm_video_playback,
)

INLINE_ATTACHMENT_TYPES = {
    "audio/mpeg", "audio/mp4", "audio/ogg",
    "audio/wav", "audio/webm", "image/gif", "image/jpeg", "image/png", "image/webp", "image/avif", "image/bmp", "image/vnd.microsoft.icon",
    "video/mp4", "video/webm", "video/quicktime",
}
VIDEO_EXTENSION_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".mpeg": "video/mpeg", ".mpg": "video/mpeg", ".3gp": "video/3gpp",
    ".3g2": "video/3gpp2", ".ts": "video/mp2t", ".mts": "video/mp2t",
    ".m2ts": "video/mp2t", ".flv": "video/x-flv", ".ogv": "video/ogg",
    ".wmv": "video/x-ms-wmv", ".asf": "video/x-ms-asf", ".vob": "video/x-ms-vob",
    ".rm": "video/vnd.rn-realvideo", ".rmvb": "video/vnd.rn-realvideo",
}

VISIBLE_ATTACHMENT = """
    FROM attachments a
    JOIN message_attachments ma ON ma.attachment_id = a.id
    JOIN messages m ON m.id = ma.message_id
    JOIN chats c ON c.id = m.chat_id
    JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE a.id = ? AND m.deleted_at IS NULL AND cm.user_id = ?
      AND cm.trashed_at IS NULL AND cm.removed_at IS NULL AND m.id > cm.history_after
"""
GROUP_CACHE = "private, no-cache, max-age=0, must-revalidate"


def register_attachment_routes(
    app: Flask, *, login_required, csrf_required, current_user_id, get_db,
    feed_write_response, blocked_response, session_credentials_revoked,
    message_select, serialize_message, utc_now, save_uploaded_file_once,
    unlink_if_available, respond_as_test_companion, notify_chat_members, enqueue_message_push,
    emit_chat_event, schedule_push_for_message,
    message_text_limit: int, album_limit: int,
) -> None:
    @app.post("/api/chats/<int:chat_id>/attachments")
    @login_required
    @csrf_required
    def api_upload_attachment(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if denied := write_denial(connection, chat_id, user_id):
            return denied
        if readonly := feed_write_response(connection, chat_id):
            return readonly
        if blocked := blocked_response(connection, chat_id, user_id):
            return blocked
        client_id = str(request.form.get("client_id", "")).strip()[:80] or None
        message_client_id = str(request.form.get("message_client_id", "")).strip()[:80] or client_id
        message_body = str(request.form.get("body", "")).strip()
        if len(message_body) > message_text_limit:
            return jsonify({"error": "Сообщение длиннее 12000 символов"}), 400
        reply_value = str(request.form.get("reply_to_id", "")).strip()
        reply_quote = str(request.form.get("reply_quote", ""))
        try:
            reply_to_id = int(reply_value) if reply_value else None
        except ValueError:
            return jsonify({"error": "Некорректное исходное сообщение"}), 400
        if error := reply_error(connection, chat_id, reply_to_id, reply_quote, user_id=user_id,
                                missing="Исходное сообщение не найдено в этом чате"):
            return jsonify({"error": error}), 400
        try:
            attachment_position = int(request.form.get("position", 0))
            attachment_total = int(request.form.get("total", 1))
        except (TypeError, ValueError):
            return jsonify({"error": "Некорректная медиагруппа"}), 400
        if not (0 <= attachment_position < attachment_total <= album_limit):
            return jsonify({"error": "Некорректная медиагруппа"}), 400
        if attachment_total > 1 and not client_id:
            return jsonify({"error": "Некорректная медиагруппа"}), 400

        def group_state():
            return connection.execute(
                """SELECT chat_id, total FROM media_group_parts
                   WHERE sender_id=? AND client_id=? LIMIT 1""",
                (user_id, message_client_id),
            ).fetchone() if message_client_id else None

        def group_conflict():
            return jsonify({"error": "Параметры медиагруппы изменились", "code": "MEDIA_GROUP_CONFLICT"}), 409

        group = group_state()
        if group and (group["chat_id"] != chat_id or group["total"] != attachment_total):
            return group_conflict()
        if client_id and not group:
            existing_attachment = connection.execute(
                "SELECT id FROM attachments WHERE uploader_id = ? AND client_id = ?", (user_id, client_id)
            ).fetchone()
            if existing_attachment:
                existing = connection.execute(
                    message_select("m.id = (SELECT message_id FROM message_attachments WHERE attachment_id = ? LIMIT 1)"),
                    (user_id, int(existing_attachment["id"])),
                ).fetchone()
                if existing:
                    if existing["chat_id"] != chat_id or existing["client_id"] != message_client_id:
                        return group_conflict()
                    return jsonify({"message": serialize_message(existing, user_id), "duplicate": True})
        stored_message = connection.execute("SELECT chat_id FROM messages WHERE sender_id = ? AND client_id = ?", (user_id, message_client_id)).fetchone() if message_client_id else None
        if stored_message and int(stored_message["chat_id"]) != chat_id:
            return jsonify({"error": "Идентификатор медиагруппы уже используется"}), 409
        upload = request.files.get("file")
        if not upload or not upload.filename:
            return jsonify({"error": "Выберите файл"}), 400
        candidate_content_type = (upload.mimetype or "").lower().strip()
        content_type = candidate_content_type if re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", candidate_content_type) else "application/octet-stream"
        safe_name = secure_filename(upload.filename) or "attachment"
        inferred_video_type = VIDEO_EXTENSION_TYPES.get(Path(safe_name).suffix.lower())
        if inferred_video_type and not content_type.startswith(("image/", "audio/")):
            content_type = inferred_video_type
        key_seed = hashlib.sha256(f"{user_id}:{client_id}".encode()).hexdigest() if client_id else uuid.uuid4().hex
        storage_key = f"{key_seed}{Path(safe_name).suffix.lower()[:12]}"
        target = Path(str(current_app.config["UPLOAD_FOLDER"])) / storage_key
        upload_limit = int(current_app.config["VIDEO_MAX_BYTES"] if content_type.startswith("video/") else current_app.config["ATTACHMENT_MAX_BYTES"])
        upload.stream.seek(0, 2)
        reserved_size = upload.stream.tell()
        upload.stream.seek(0)
        if reserved_size > upload_limit:
            return jsonify({"error": "Файл больше 100 МБ"}), 413
        connection.execute("INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at) VALUES (?, ?, ?, ?)",
                           (storage_key, user_id, reserved_size, utc_now()))
        connection.commit()
        reserved = connection.execute("SELECT size FROM attachment_storage_reservations WHERE storage_key = ?", (storage_key,)).fetchone()
        if not reserved or int(reserved["size"]) != reserved_size:
            return jsonify({"error": "Повторная загрузка содержит другой файл", "code": "UPLOAD_RETRY_CONFLICT"}), 409
        # Failed/uncertain writes remain charged; retries reuse this reservation.
        try:
            stored_size = save_uploaded_file_once(upload, target, upload_limit)
        except OverflowError:
            return jsonify({"error": "Файл больше 100 МБ"}), 413
        except FileExistsError:
            return jsonify({"error": "Повторная загрузка содержит другой файл", "code": "UPLOAD_RETRY_CONFLICT"}), 409
        image_metadata = detected_image_metadata(target)
        if image_metadata:
            content_type = image_metadata['content_type']
        preview_upload = request.files.get("preview")
        if preview_upload and content_type.startswith(("image/", "video/")):
            store_uploaded_preview(target, preview_upload.read(MAX_PREVIEW_BYTES + 1))
        attachment_kind = "voice" if request.form.get("kind") == "voice" or content_type.startswith("audio/") else "file"
        def media_dimension(name: str) -> int | None:
            try:
                value = int(str(request.form.get(name, "")).strip())
            except (TypeError, ValueError):
                return None
            return value if 1 <= value <= 8192 else None
        media_width = media_dimension("width")
        media_height = media_dimension("height")
        if image_metadata:
            media_width, media_height = image_metadata['width'], image_metadata['height']
        transcript = str(request.form.get("transcript", "")).strip()[:8000] if attachment_kind == "voice" else ""
        created_at = utc_now()
        # Streaming a large file or preparing its preview can outlive session
        # revocation, removal from a group, or account deletion. Authorize again
        # under the same write lock as publication so those operations cannot
        # interleave between this check and the message commit.
        connection.execute("BEGIN IMMEDIATE")
        retired = connection.execute(
            "SELECT 1 FROM account_security WHERE user_id=? AND deleted_at IS NOT NULL", (user_id,),
        ).fetchone()

        def abort_upload(response):
            connection.rollback()
            if retired:
                # Other in-flight retries may still publish the same bytes.
                # Keep their charged ownership reservation so each late writer
                # can perform this check too. Never unlink an existing attached
                # or forwarded original, including a concurrently committed one.
                connection.execute("BEGIN IMMEDIATE")
                private = connection.execute(
                    """SELECT 1 FROM attachment_storage_reservations reservation
                       JOIN account_security security ON security.user_id=reservation.user_id
                       WHERE reservation.storage_key=? AND reservation.user_id=?
                         AND security.deleted_at IS NOT NULL
                         AND NOT EXISTS(SELECT 1 FROM attachments WHERE storage_key=reservation.storage_key)""",
                    (storage_key, user_id),
                ).fetchone()
                if private:
                    unlink_if_available(target)
                connection.commit()
            return response

        if retired or session_credentials_revoked(connection, user_id):
            return abort_upload((jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401))
        if denied := write_denial(connection, chat_id, user_id):
            return abort_upload(denied)
        if error := reply_error(connection, chat_id, reply_to_id, reply_quote, user_id=user_id,
                                missing="Исходное сообщение не найдено в этом чате"):
            return abort_upload((jsonify({"error": error}), 400))
        if readonly := feed_write_response(connection, chat_id):
            return abort_upload(readonly)
        if blocked := blocked_response(connection, chat_id, user_id):
            return abort_upload(blocked)
        group = group_state()
        if group and (group["chat_id"] != chat_id or group["total"] != attachment_total):
            return abort_upload(group_conflict())
        if attachment_total > 1:
            occupied = connection.execute(
                """SELECT a.client_id FROM media_group_parts p JOIN attachments a ON a.id=p.attachment_id
                   WHERE p.sender_id=? AND p.client_id=? AND p.position=?""",
                (user_id, message_client_id, attachment_position),
            ).fetchone()
            if occupied and occupied["client_id"] != client_id:
                return abort_upload(group_conflict())
        attachment_cursor = connection.execute(
            "INSERT OR IGNORE INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, width, height, kind, client_id, created_at, spoiler) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (chat_id, user_id, storage_key, upload.filename[:240], content_type, stored_size, media_width, media_height, attachment_kind, client_id, created_at, int(request.form.get("spoiler") == "1" and content_type.startswith("image/"))),
        )
        attachment_id = int(attachment_cursor.lastrowid) if attachment_cursor.rowcount else 0
        if not attachment_cursor.rowcount and client_id:
            stored_attachment = connection.execute(
                "SELECT id,chat_id FROM attachments WHERE uploader_id = ? AND client_id = ?", (user_id, client_id)
            ).fetchone()
            if not stored_attachment or stored_attachment["chat_id"] != chat_id:
                return abort_upload(group_conflict())
            attachment_id = int(stored_attachment["id"])
            if connection.execute(
                """SELECT 1 FROM message_attachments ma JOIN messages m ON m.id=ma.message_id
                   JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=?
                   WHERE ma.attachment_id=? AND m.chat_id=? AND m.id<=cm.history_after""",
                (user_id, attachment_id, chat_id),
            ).fetchone():
                return abort_upload(group_conflict())
        stored_message = connection.execute(
            """SELECT m.id,m.chat_id,cm.history_after FROM messages m
               LEFT JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=m.sender_id
               WHERE m.sender_id=? AND m.client_id=?""", (user_id, message_client_id)
        ).fetchone() if message_client_id else None
        if stored_message and (stored_message["chat_id"] != chat_id or stored_message["id"] <= stored_message["history_after"]):
            return abort_upload(group_conflict())
        if attachment_total > 1 and (group or not stored_message):
            staged = connection.execute(
                """INSERT INTO media_group_parts
                   (sender_id, client_id, chat_id, position, total, attachment_id, body, kind,
                    transcript, reply_to_id, reply_quote, created_at)
                   SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                   WHERE NOT EXISTS (SELECT 1 FROM media_group_parts
                     WHERE (sender_id=? AND client_id=? AND position=?) OR attachment_id=?)
                     AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id=?)""",
                (user_id, message_client_id, chat_id, attachment_position, attachment_total, attachment_id,
                 message_body or f"Медиа · {attachment_total}", "voice" if attachment_kind == "voice" else "text",
                 transcript, reply_to_id, reply_quote, created_at,
                 user_id, message_client_id, attachment_position, attachment_id, attachment_id),
            )
            part = connection.execute(
                """SELECT attachment_id, published_here FROM media_group_parts
                   WHERE sender_id=? AND client_id=? AND position=?""",
                (user_id, message_client_id, attachment_position),
            ).fetchone()
            if not part or part["attachment_id"] != attachment_id:
                return abort_upload(group_conflict())
            message_created = bool(staged.rowcount and part["published_here"])
            # A staged part alone has no message to serialize. The trigger
            # publishes it only with the last part, under this same write lock.
            row = connection.execute(
                message_select("m.sender_id=? AND m.client_id=?"), (user_id, user_id, message_client_id),
            ).fetchone() if message_created or stored_message is not None else None
            if message_created:
                message_id = int(row["id"])
                if respond_as_test_companion(connection, chat_id, user_id, message_id, "вложение") is None:
                    notify_chat_members(connection, chat_id, message_id, user_id, created_at)
                    enqueue_message_push(connection, current_app.config, message_id)
            connection.commit()
            warm_attachment_previews(target, content_type)
            warm_video_playback(target, content_type)
            if message_created:
                schedule_push_for_message(current_app.config, chat_id, message_id, user_id)
            return jsonify({"message": serialize_message(row, user_id) if row else None,
                            "staged": not bool(row), "duplicate": not bool(staged.rowcount)}), 201 if staged.rowcount else 200
        if attachment_total > 1 and stored_message:
            occupied = connection.execute(
                "SELECT attachment_id FROM message_attachments WHERE message_id=? AND position=? AND attachment_id!=?",
                (stored_message["id"], attachment_position, attachment_id),
            ).fetchone()
            if occupied:
                return abort_upload(group_conflict())
        message_created = stored_message is None
        if message_created:
            stored_body = message_body or ("Голосовое сообщение" if attachment_kind == "voice" else (f"Медиа · {attachment_total}" if attachment_total > 1 else upload.filename[:240]))
            cursor = connection.execute(
                "INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, attachment_id, transcript, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (chat_id, user_id, stored_body, "voice" if attachment_kind == "voice" else "text", attachment_id, transcript, reply_to_id, reply_quote, message_client_id, created_at),
            )
            message_id = int(cursor.lastrowid) if cursor.rowcount else 0
            if not cursor.rowcount and message_client_id:
                stored_message = connection.execute(
                    "SELECT id FROM messages WHERE sender_id = ? AND client_id = ?", (user_id, message_client_id)
                ).fetchone()
                message_id = int(stored_message["id"])
                message_created = False
        else:
            message_id = int(stored_message["id"])
        connection.execute(
            "INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position) VALUES (?, ?, ?)",
            (message_id, attachment_id, attachment_position),
        )
        if message_created and respond_as_test_companion(connection, chat_id, user_id, message_id, "вложение") is None:
            notify_chat_members(connection, chat_id, message_id, user_id, created_at)
            enqueue_message_push(connection, current_app.config, message_id)
        elif not message_created and attachment_cursor.rowcount:
            emit_chat_event(connection, chat_id, "chat", {"message_id": message_id, "attachments_updated": True})
        connection.commit()
        warm_attachment_previews(target, content_type)
        warm_video_playback(target, content_type)
        if message_created:
            schedule_push_for_message(current_app.config, chat_id, message_id, user_id)
        row = connection.execute(message_select("m.id = ?"), (user_id, message_id)).fetchone()
        if not row:
            return jsonify({"error": "Сообщение не найдено"}), 404
        return jsonify({"message": serialize_message(row, user_id), "duplicate": not bool(attachment_cursor.rowcount)}), 201 if attachment_cursor.rowcount else 200

    @app.get("/api/attachments/<int:attachment_id>")
    @login_required
    def api_attachment(attachment_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        # A forward can expose the same file in another chat. Check the
        # actual visible references before conditional or range handling.
        row = connection.execute(
            f"SELECT a.*, MAX(c.kind = 'group') AS in_group {VISIBLE_ATTACHMENT} GROUP BY a.id",
            (attachment_id, user_id),
        ).fetchone()
        if not row:
            return jsonify({"error": "Файл не найден"}), 404
        # Group access and history can change without a session cookie change.
        preview_cache = GROUP_CACHE if row["in_group"] else "private, max-age=86400"
        path = Path(str(current_app.config["UPLOAD_FOLDER"])) / row["storage_key"]
        if not path.is_file():
            return jsonify({"error": "Файл недоступен"}), 404
        force_download = request.args.get("download") == "1"
        playback_variant = request.args.get("playback")
        if request.args.get("playback_options") == "1" and not force_download:
            if not str(row["content_type"]).lower().startswith("video/"):
                return jsonify({"error": "Файл не является видео"}), 400
            qualities = video_playback_options(path)
            qualities[0].update({key: qualities[0].get(key) or row[key] for key in ('width', 'height')})
            response = jsonify({"qualities": qualities})
            response.headers["Cache-Control"] = "no-store"
            response.headers["Vary"] = "Cookie"
            return response
        if playback_variant == "audio" and not force_download:
            state, result = voice_playback(path, str(row["content_type"]))
            if state == "unsupported":
                return jsonify({"error": "Для этого файла нет совместимого аудиоформата"}), 415
            if request.args.get("playback_status") == "1":
                response = jsonify({"state": state, "retry_after": 60 if state == "failed" else 1})
                response.headers["Cache-Control"] = "no-store"
            elif result is None:
                failed = state == "failed"
                response = jsonify({"error": "Аудио недоступно" if failed else "Аудио готовится",
                                    "code": "PLAYBACK_FAILED" if failed else "PLAYBACK_PREPARING"})
                response.status_code = 503
                response.headers["Retry-After"] = "60" if failed else "1"
                response.headers["Cache-Control"] = "no-store"
            else:
                response = make_response(send_file(result, mimetype="audio/mp4", conditional=True))
                response.headers["Cache-Control"] = preview_cache
                response.headers["X-Content-Type-Options"] = "nosniff"
            response.headers["Vary"] = "Cookie"
            return response
        if playback_variant in {"1", "compat", "full"} and not force_download:
            if not str(row["content_type"]).lower().startswith("video/"):
                return jsonify({"error": "Файл не является видео"}), 400
            if request.args.get("playback_status") == "1":
                state = video_playback_status(path, str(row["content_type"]), compat=playback_variant == "compat", full=playback_variant == "full")
                # Clients with adaptive polling can check a short conversion early.
                # Installed clients still read the old interval in whole seconds.
                payload = {"state": state, "retry_after": 3 if state != "failed" else 60}
                if state == "preparing":
                    payload["retry_after_ms"] = 250
                response = jsonify(payload)
                response.headers["Cache-Control"] = "no-store"
                response.headers["Vary"] = "Cookie"
                return response
            playable = attachment_playback(path, str(row["content_type"]), compat=playback_variant == "compat", wait=request.args.get("playback_ready") != "1", full=playback_variant == "full")
            if playable is None:
                response = jsonify({"error": "Видео подготавливается", "code": "PLAYBACK_PREPARING"})
                response.status_code = 503
                response.headers["Cache-Control"] = "no-store"
                response.headers["Retry-After"] = "3"
                return response
            response = make_response(send_file(playable, mimetype="video/mp4", conditional=True))
            response.headers["Cache-Control"] = preview_cache
            response.headers["Vary"] = "Cookie"
            return response
        preview_variant = request.args.get("preview")
        if preview_variant and not force_download:
            if preview_variant not in {"thumb", "display", "full", "timeline"} or (
                    preview_variant == "timeline" and not str(row["content_type"]).startswith("video/")):
                return jsonify({"error": "Некорректный размер превью"}), 400
            preview = attachment_preview(path, str(row["content_type"]), preview_variant)
            if preview is None:
                response = jsonify({"error": "Превью пока недоступно", "code": "PREVIEW_UNAVAILABLE"})
                response.status_code = 503
                response.headers["Cache-Control"] = "no-store"
                response.headers["Retry-After"] = "2"
                return response
            if preview_variant != "timeline":
                warm_video_playback(path, str(row["content_type"]))
            response = make_response(send_file(preview, mimetype="image/webp", conditional=True))
            response.headers["Cache-Control"] = preview_cache
            response.headers["Vary"] = "Cookie"
            return response
        display_inline = not force_download and (
            str(row["content_type"]).lower() in INLINE_ATTACHMENT_TYPES
        )
        response = make_response(send_file(
            path,
            mimetype=row["content_type"],
            as_attachment=not display_inline,
            download_name=row["original_name"],
            conditional=True,
        ))
        response.headers["Cache-Control"] = GROUP_CACHE if row["in_group"] else "private, max-age=3600, stale-while-revalidate=60"
        response.headers["Vary"] = "Cookie"
        return response

    @app.patch("/api/attachments/<int:attachment_id>/dimensions")
    @login_required
    @csrf_required
    def api_attachment_dimensions(attachment_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        try:
            width, height = int(payload.get("width")), int(payload.get("height"))
        except (TypeError, ValueError):
            return jsonify({"error": "Некорректный размер медиа"}), 400
        if not (1 <= width <= 8192 and 1 <= height <= 8192):
            return jsonify({"error": "Некорректный размер медиа"}), 400
        visible = connection.execute(
            f"SELECT 1 {VISIBLE_ATTACHMENT} LIMIT 1", (attachment_id, user_id),
        ).fetchone()
        if not visible:
            return jsonify({"error": "Файл не найден"}), 404
        connection.execute(
            "UPDATE attachments SET width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?",
            (width, height, attachment_id),
        )
        connection.commit()
        return jsonify({"ok": True, "width": width, "height": height})
