from __future__ import annotations

from concurrent.futures import as_completed
from contextlib import closing

import base64
import gzip
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import warnings
from io import BytesIO
from datetime import UTC, datetime, timedelta
from functools import lru_cache, wraps
from pathlib import Path
from typing import Any, Callable, TypeVar
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request as UrlRequest, urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import (
    Flask,
    Response,
    current_app,
    g,
    has_request_context,
    jsonify,
    make_response,
    redirect,
    render_template,
    request,
    send_file,
    session,
)
from flask.sessions import SecureCookieSessionInterface
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.exceptions import HTTPException
from werkzeug.utils import secure_filename
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from PIL import Image, ImageDraw, ImageFont
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from takt_maintenance import create_sqlite_snapshot
from takt_release import client_assets, compute_release
from takt_downloads import register_download_routes
from takt_conversation_reads import register_conversation_reads
from takt_attachment_routes import register_attachment_routes
from takt_realtime import EventWakeups, RealtimeConnection, RealtimeWorker, RETENTION_SCHEMA
from takt_realtime_routes import register_realtime_routes
from takt_state_routes import register_state_routes
from takt_push_delivery import push_delivery_pool
import takt_search
import takt_account
import takt_identity
import takt_breach
import takt_admin
import takt_calls
import takt_push_queue
import takt_feeds
import takt_hero_packs
import takt_spotify
import takt_aestryon
import takt_dispute


# Keep application-level imports stable for maintenance tools and server integrations.
# Leaf modules never import app.py, which would create a second Flask application.
from takt_chat_access import (
    block_state, blocked_response, direct_chat_block, feed_write_response, is_service_moderator,
    request_supports_feeds, require_group_admin, require_membership, user_is_online, write_denial,
)
from takt_chat_summaries import SAVED_CHAT_TITLE, chat_for_user, chat_summary_batch, extract_chat_summary
from takt_message_content import (
    BLOCK_EVENT_PREFIX, CALL_EVENT_PREFIX, MESSAGE_IDN_ZONES, MESSAGE_TEXT_MAX_CHARACTERS,
    PROVIDER_MEDIA_PREFIX, PROVIDER_MEDIA_V2_PREFIX, block_event_label, call_event_label,
    conceal_message_spoilers, message_links, message_preview_slice, provider_media_body,
    provider_media_from_body, reply_quote_matches, system_event_label, valid_giphy_url, visible_message_text,
)
from takt_message_rows import TEST_COMPANION_PLATFORM_ID, message_select, pinned_messages_for_chat, serialize_message
from takt_message_publish import register_message_publication
from takt_message_actions import register_message_actions
from takt_group_routes import leave_admin_role, register_group_routes, revoke_group_access
from takt_search_routes import register_search_routes

try:
    from pywebpush import webpush as webpush_send
except ImportError:  # Local source checks can run before optional production dependencies are installed.
    webpush_send = None

try:
    import firebase_admin
    from firebase_admin import credentials as firebase_credentials
    from firebase_admin import messaging as firebase_messaging
except ImportError:  # Android FCM remains disabled until the production dependency is installed.
    firebase_admin = None
    firebase_credentials = None
    firebase_messaging = None


PROFILE_AVATAR_MAX_BYTES = 4 * 1024 * 1024
ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024
MEDIA_GROUP_MAX_ATTACHMENTS = 20
VIDEO_MAX_BYTES = 100 * 1024 * 1024
UPLOAD_REQUEST_MAX_BYTES = max(ATTACHMENT_MAX_BYTES, VIDEO_MAX_BYTES) + 1024 * 1024
APP_RELEASE = os.environ.get("TAKT_RELEASE") or compute_release(Path(__file__).resolve().parent)
DATABASE_SCHEMA_VERSION = 48
PROFILE_AVATAR_TYPES = {
    "image/jpeg": (".jpg", b"\xff\xd8\xff"),
    "image/png": (".png", b"\x89PNG\r\n\x1a\n"),
    "image/webp": (".webp", b"RIFF"),
    "image/gif": (".gif", b"GIF"),
}
PROFILE_AVATAR_MAX_DIMENSION = 8192
PROFILE_AVATAR_MAX_PIXELS = 16 * 1024 * 1024
PROFILE_AVATAR_MAX_GIF_FRAMES = 512
PROFILE_AVATAR_MAX_GIF_PIXELS = 64 * 1024 * 1024
PROFILE_AVATAR_CROP_MAX_PIXELS = 16 * 1024 * 1024
PROFILE_AVATAR_FORMATS = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
}
YOUTUBE_VIDEO_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{6,15}$")
PRODUCTION_APP_ORIGIN = "https://151.243.181.177"
NATIVE_YOUTUBE_ORIGIN = PRODUCTION_APP_ORIGIN
NATIVE_APP_IDENTITY = "https://chat.meguneri.takt"
LINK_PREVIEW_MAX_BYTES = 2 * 1024 * 1024
LINK_PREVIEW_METADATA_MAX_BYTES = 64 * 1024
APPEARANCE_THEMES = {"dark", "graphite", "cosmos", "kda-firestar", "aurora", "aestryon", "light"}
MESSAGE_COLORS = {"auto", "blue", "violet", "teal", "green", "coral", "graphite", "rose", "amber", "cyan", "indigo", "mint", "raspberry", "plum"}


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL,
    password_hash TEXT,
    platform_user_id TEXT UNIQUE,
    bio TEXT NOT NULL DEFAULT '',
    last_seen TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    avatar TEXT NOT NULL,
    accent TEXT NOT NULL DEFAULT 'blue',
    muted INTEGER NOT NULL DEFAULT 0,
    saved_owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    feed_key TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT,
    trashed_at TEXT,
    removed_at TEXT,
    history_after INTEGER NOT NULL DEFAULT 0,
    events_after INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id != blocked_id)
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice', 'system')),
    reply_to_id INTEGER REFERENCES messages(id),
    reply_quote TEXT NOT NULL DEFAULT '',
    forwarded_from_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    attachment_id INTEGER REFERENCES attachments(id),
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    read_at TEXT,
    edited_at TEXT,
    deleted_at TEXT,
    transcript TEXT NOT NULL DEFAULT '',
    client_id TEXT
);
CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    uploader_id INTEGER NOT NULL REFERENCES users(id),
    storage_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    spoiler INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'voice')),
    client_id TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_attachments (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (message_id, attachment_id)
);
CREATE TABLE IF NOT EXISTS chat_pinned_messages (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    pinned_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id)
);
CREATE TABLE IF NOT EXISTS profile_avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_avatar_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL CHECK (action IN ('uploaded', 'deleted')),
    content_type TEXT,
    size INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profile_avatar_events_user_created
    ON profile_avatar_events(user_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_recent
    ON chat_pinned_messages(chat_id, pinned_at DESC, message_id DESC);
CREATE TABLE IF NOT EXISTS inbox_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'reply',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'later', 'done')),
    remind_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_read_state (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
);
CREATE TABLE IF NOT EXISTS realtime_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'chat', 'delivery', 'read', 'typing', 'presence', 'call')),
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_typing_state (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS user_presence_sessions (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    presence_id TEXT NOT NULL,
    active_until INTEGER NOT NULL,
    last_seen TEXT NOT NULL,
    PRIMARY KEY (user_id, presence_id)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS native_push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('android')),
    token TEXT NOT NULL UNIQUE,
    refresh_secret_hash TEXT NOT NULL,
    read_sync INTEGER NOT NULL DEFAULT 0,
    call_alerts INTEGER NOT NULL DEFAULT 0,
    refresh_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    UNIQUE(device_id, platform)
);
CREATE TABLE IF NOT EXISTS notification_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    quiet_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start TEXT NOT NULL DEFAULT '22:00',
    quiet_end TEXT NOT NULL DEFAULT '08:00',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_notification_settings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'all' CHECK (mode IN ('all', 'mentions', 'muted')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
);
CREATE TABLE IF NOT EXISTS user_appearance_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL CHECK (theme IN ('dark', 'graphite', 'cosmos', 'kda-firestar', 'aurora', 'aestryon', 'light')),
    message_color TEXT NOT NULL CHECK (message_color IN ('auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum')),
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS drafts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    reply_quote TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
);
CREATE TABLE IF NOT EXISTS chat_invites (
    token TEXT PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    use_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS group_policy (
    chat_id INTEGER PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    approval_required INTEGER NOT NULL DEFAULT 0 CHECK (approval_required IN (0,1)),
    history TEXT NOT NULL DEFAULT 'full' CHECK (history IN ('full','from_join'))
);
CREATE TABLE IF NOT EXISTS group_join_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL REFERENCES chat_invites(token) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_requests_token ON group_join_requests(token);
CREATE TABLE IF NOT EXISTS group_exclusions (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS abuse_reports (
    id INTEGER PRIMARY KEY,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    subject_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    message_excerpt TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL CHECK (reason IN ('spam', 'scam', 'harassment', 'other')),
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    resolution TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    public_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS moderation_audit (
    id INTEGER PRIMARY KEY,
    report_id INTEGER NOT NULL REFERENCES abuse_reports(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('submitted', 'dismiss', 'remove_message')),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moderation_audit_report ON moderation_audit(report_id, id);
CREATE TABLE IF NOT EXISTS e2ee_devices (
    device_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    identity_key TEXT NOT NULL,
    credential TEXT NOT NULL,
    cipher_suite TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
    approval_challenge TEXT NOT NULL,
    created_at TEXT NOT NULL,
    approved_at TEXT,
    approved_by_device_id TEXT,
    revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS mls_key_packages (
    id INTEGER PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES e2ee_devices(device_id) ON DELETE CASCADE,
    cipher_suite TEXT NOT NULL,
    key_package TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    claimed_at TEXT,
    claimed_by_device_id TEXT,
    claim_id TEXT
);
CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    initiator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('audio', 'video')),
    status TEXT NOT NULL CHECK (status IN ('ringing', 'active', 'declined', 'ended')),
    created_at TEXT NOT NULL,
    ended_at TEXT,
    answered_at TEXT
);
CREATE TABLE IF NOT EXISTS call_signals (
    id INTEGER PRIMARY KEY,
    call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS media_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('gif', 'sticker')),
    url TEXT NOT NULL,
    preview_url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    width INTEGER,
    height INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, provider, provider_id)
);
CREATE TABLE IF NOT EXISTS emoji_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, emoji)
);
CREATE TABLE IF NOT EXISTS app_session_bindings (
    token_hash TEXT PRIMARY KEY,
    revoked_at TEXT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_session_bindings_device ON app_session_bindings(device_id, user_id);
CREATE TABLE IF NOT EXISTS realtime_poll_leases (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_realtime_poll_leases_user ON realtime_poll_leases(user_id, expires_at);
CREATE TABLE IF NOT EXISTS api_rate_limits (
    scope TEXT NOT NULL,
    subject_hash TEXT NOT NULL,
    bucket_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope, subject_hash, bucket_start)
);
CREATE TABLE IF NOT EXISTS operational_metrics (
    bucket_start INTEGER NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'realtime_reconnect', 'upload_error', 'push_failure', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms')),
    dimension TEXT NOT NULL DEFAULT 'none',
    sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
    value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
    PRIMARY KEY (bucket_start, metric, dimension)
);
CREATE TABLE IF NOT EXISTS operational_latency_histograms (
    bucket_start INTEGER NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms')),
    dimension TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'unknown',
    release TEXT NOT NULL DEFAULT 'unknown',
    upper_bound_ms INTEGER NOT NULL CHECK (upper_bound_ms > 0),
    sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
    value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
    PRIMARY KEY (bucket_start, metric, dimension, platform, release, upper_bound_ms)
);
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_reactions_message ON message_reactions(message_id);
CREATE INDEX IF NOT EXISTS idx_drafts_user_updated ON drafts(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_invites_chat ON chat_invites(chat_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_abuse_reports_chat_status ON abuse_reports(chat_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_abuse_reports_open_message ON abuse_reports(reporter_id, message_id) WHERE message_id IS NOT NULL AND status = 'open';
CREATE INDEX IF NOT EXISTS idx_sessions_user_seen ON app_sessions(user_id, last_seen);
CREATE INDEX IF NOT EXISTS idx_realtime_events_user_cursor ON realtime_events(user_id, id);
CREATE INDEX IF NOT EXISTS idx_realtime_events_created ON realtime_events(created_at);
CREATE INDEX IF NOT EXISTS idx_typing_expiry ON chat_typing_state(expires_at);
CREATE INDEX IF NOT EXISTS idx_presence_sessions_expiry ON user_presence_sessions(active_until, user_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id, last_used_at);
CREATE INDEX IF NOT EXISTS idx_native_push_subscriptions_user ON native_push_subscriptions(user_id, last_used_at);
CREATE INDEX IF NOT EXISTS idx_e2ee_devices_user_status ON e2ee_devices(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_mls_key_packages_available ON mls_key_packages(device_id, claimed_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_notification_settings_chat ON chat_notification_settings(chat_id, user_id);
CREATE INDEX IF NOT EXISTS idx_calls_still_ringing ON calls(created_at,chat_id) WHERE status='ringing';
CREATE INDEX IF NOT EXISTS idx_calls_chat_created ON calls(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_call_signals_call_id ON call_signals(call_id, id);
CREATE INDEX IF NOT EXISTS idx_media_favorites_user_created ON media_favorites(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_rate_limits_bucket ON api_rate_limits(bucket_start);
CREATE INDEX IF NOT EXISTS idx_operational_metrics_metric_bucket ON operational_metrics(metric, bucket_start);
CREATE INDEX IF NOT EXISTS idx_inbox_user_status ON inbox_items(user_id, status);
CREATE INDEX IF NOT EXISTS idx_users_search ON users(username, display_name);
CREATE INDEX IF NOT EXISTS idx_attachments_chat ON attachments(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment ON message_attachments(attachment_id, message_id);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id, blocker_id);
-- Atomic limits also cover concurrent requests and legacy rows.
CREATE TRIGGER IF NOT EXISTS trg_mls_retained_quota BEFORE INSERT ON mls_key_packages
WHEN NOT EXISTS (SELECT 1 FROM mls_key_packages WHERE reference = NEW.reference)
AND ((SELECT COUNT(*) FROM mls_key_packages WHERE user_id = NEW.user_id) >= 500
  OR (SELECT COUNT(*) FROM mls_key_packages WHERE device_id = NEW.device_id) >= 100)
BEGIN SELECT RAISE(ABORT, 'KEY_PACKAGE_QUOTA'); END;
CREATE TRIGGER IF NOT EXISTS trg_push_retained_quota BEFORE INSERT ON push_subscriptions
WHEN NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = NEW.endpoint AND user_id = NEW.user_id)
AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT'); END;
CREATE TRIGGER IF NOT EXISTS trg_push_transfer_quota BEFORE UPDATE OF user_id ON push_subscriptions
WHEN NEW.user_id != OLD.user_id AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT'); END;
CREATE TABLE IF NOT EXISTS attachment_storage_reservations (
    storage_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size INTEGER NOT NULL CHECK(size >= 0), created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachment_storage_reservations_user ON attachment_storage_reservations(user_id);
INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at)
SELECT storage_key, uploader_id, size, created_at FROM attachments;
CREATE TRIGGER IF NOT EXISTS trg_attachment_storage_quota BEFORE INSERT ON attachment_storage_reservations
WHEN NOT EXISTS (SELECT 1 FROM attachment_storage_reservations WHERE storage_key = NEW.storage_key)
AND ((SELECT COUNT(*) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) >= 10000
 OR (SELECT COALESCE(SUM(size), 0) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) + NEW.size > 10737418240)
BEGIN SELECT RAISE(ABORT, 'STORAGE_QUOTA'); END;
CREATE TABLE IF NOT EXISTS media_group_parts (
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    total INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL UNIQUE REFERENCES attachments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    kind TEXT NOT NULL,
    transcript TEXT NOT NULL,
    reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    reply_quote TEXT NOT NULL,
    created_at TEXT NOT NULL,
    published_here INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (sender_id, client_id, position),
    CHECK (position >= 0 AND position < total AND total BETWEEN 2 AND 20)
);
CREATE TRIGGER IF NOT EXISTS trg_media_group_publish AFTER INSERT ON media_group_parts
WHEN (SELECT COUNT(*) FROM media_group_parts
      WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id) = NEW.total
BEGIN
    INSERT INTO messages
        (chat_id, sender_id, body, kind, attachment_id, transcript, reply_to_id, reply_quote, client_id, created_at)
    SELECT chat_id, sender_id, body, kind, attachment_id, transcript,
           CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id=media_group_parts.reply_to_id AND deleted_at IS NULL)
                THEN reply_to_id END,
           CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id=media_group_parts.reply_to_id AND deleted_at IS NULL)
                THEN reply_quote ELSE '' END,
           client_id, NEW.created_at
    FROM media_group_parts
    WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id AND position=0;
    INSERT INTO message_attachments (message_id, attachment_id, position)
    SELECT m.id, p.attachment_id, p.position
    FROM media_group_parts p JOIN messages m
        ON m.sender_id=p.sender_id AND m.client_id=p.client_id
    WHERE p.sender_id=NEW.sender_id AND p.client_id=NEW.client_id;
    UPDATE media_group_parts SET published_here=1
    WHERE sender_id=NEW.sender_id AND client_id=NEW.client_id AND position=NEW.position;
END;
""" + takt_feeds.SCHEMA

DEFAULT_SECRET_KEY = "takt-local-development-secret-change-me"
NEXT_SESSION_REMINDER_PREFIX = "next-session:"
TEST_COMPANION_USERNAME = "takt_test_companion"
TEST_COMPANION_NAME = "Мира · тест"
TEST_COMPANION_GREETING = (
    "Привет! Я Мира, тестовый собеседник Такта. Напиши мне — "
    "я прочитаю сообщение и сразу отвечу."
)
MLS_CIPHER_SUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519"
F = TypeVar("F", bound=Callable[..., Any])
ERROR_CODE_BY_STATUS = {
    400: "BAD_REQUEST",
    401: "AUTH_REQUIRED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    415: "UNSUPPORTED_MEDIA_TYPE",
    429: "RATE_LIMITED",
    500: "INTERNAL_ERROR",
    502: "UPSTREAM_ERROR",
    503: "SERVICE_UNAVAILABLE",
    504: "UPSTREAM_TIMEOUT",
}
ALERT_THROTTLE_SECONDS = 5 * 60
_last_server_alert_at: dict[str, float] = {}
_server_alert_lock = threading.Lock()


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def normalize_request_id(value: object) -> str:
    candidate = str(value or "").strip()
    if re.fullmatch(r"(?:[A-Fa-f0-9]{16,64}|[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})", candidate):
        return candidate
    return uuid.uuid4().hex


def safe_server_event(error: BaseException, request_id: str, route: str, method: str) -> dict[str, str]:
    """Return operational context only; never include request data or exception messages."""
    return {
        "event": "server_error",
        "severity": "error",
        "request_id": request_id,
        "release": APP_RELEASE,
        "method": method,
        "route": route,
        "error_type": type(error).__name__,
        "occurred_at": utc_now(),
    }


def _deliver_server_alert(webhook_url: str, webhook_token: str, event: dict[str, str]) -> None:
    try:
        parsed = urlsplit(webhook_url)
        if parsed.scheme != "https" or not parsed.netloc:
            return
        headers = {"Content-Type": "application/json", "User-Agent": "Takt-Server-Alert/1"}
        if webhook_token:
            headers["Authorization"] = f"Bearer {webhook_token}"
        alert_request = UrlRequest(
            webhook_url,
            data=json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode(),
            headers=headers,
            method="POST",
        )
        with urlopen(alert_request, timeout=3):
            pass
    except Exception:
        # Alert delivery must not leak its URL/token or cause a second application failure.
        return


def schedule_server_alert(config: dict[str, Any], event: dict[str, str]) -> bool:
    webhook_url = str(config.get("ALERT_WEBHOOK_URL") or "").strip()
    if not webhook_url:
        return False
    alert_key = f"{event['method']}:{event['route']}:{event['error_type']}"
    now = time.monotonic()
    with _server_alert_lock:
        previous = _last_server_alert_at.get(alert_key, 0)
        if now - previous < max(1, int(config.get("ALERT_THROTTLE_SECONDS") or ALERT_THROTTLE_SECONDS)):
            return False
        _last_server_alert_at[alert_key] = now
    threading.Thread(
        target=_deliver_server_alert,
        args=(webhook_url, str(config.get("ALERT_WEBHOOK_TOKEN") or ""), event),
        name="takt-server-alert",
        daemon=True,
    ).start()
    return True


OPERATIONAL_METRIC_DIMENSIONS = {
    "delivery_latency_ms": {"realtime"},
    "realtime_reconnect": {"events"},
    "upload_error": {"network", "4xx", "5xx", "unknown"},
    "push_failure": {"expired", "rejected", "network"},
    "ui_render_ms": {"mobile", "desktop"},
    "ui_long_task_ms": {"mobile", "desktop"},
    "chat_open_ms": {"warm", "cold", "history"},
    "media_preview_ms": {"image", "video"},
}
CLIENT_OPERATIONAL_METRICS = {"realtime_reconnect", "upload_error", "ui_render_ms", "ui_long_task_ms", "chat_open_ms", "media_preview_ms"}
OPERATIONAL_METRIC_RETENTION_SECONDS = 90 * 24 * 60 * 60
OPERATIONAL_LATENCY_BOUNDS_MS = (16, 33, 50, 100, 200, 350, 500, 750, 1000, 1500, 2500, 5000, 10000, 30000, 60000, 300000, 3600000, 86400000)
OPERATIONAL_METRIC_PLATFORMS = {'android', 'windows', 'macos', 'linux', 'web-mobile', 'web-desktop', 'server', 'unknown'}
_last_operational_metric_cleanup_bucket: int | None = None


def normalize_operational_metric(sample: object, client_only: bool = False) -> tuple[str, str, int] | None:
    if not isinstance(sample, dict):
        return None
    metric = str(sample.get("metric") or "")
    if metric not in OPERATIONAL_METRIC_DIMENSIONS or (client_only and metric not in CLIENT_OPERATIONAL_METRICS):
        return None
    dimension = str(sample.get("dimension") or "none")
    if dimension not in OPERATIONAL_METRIC_DIMENSIONS[metric]:
        return None
    try:
        value = int(sample.get("value", 1))
    except (TypeError, ValueError, OverflowError):
        return None
    maximum = 24 * 60 * 60 * 1000 if metric == "delivery_latency_ms" else 60000 if metric.endswith('_ms') else 1
    return metric, dimension, max(0, min(maximum, value))


def operational_metric_cohort(platform: object, release: object) -> tuple[str, str]:
    safe_platform = platform if isinstance(platform, str) and platform in OPERATIONAL_METRIC_PLATFORMS else 'unknown'
    safe_release = release if isinstance(release, str) and re.fullmatch(r'(?:[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,6}|sha256-[a-f0-9]{64})', release) else 'unknown'
    return safe_platform, safe_release


def record_latency_histogram(connection: sqlite3.Connection, bucket_start: int, metric: str, dimension: str,
                             values: list[int], platform: str = 'server', release: str = 'unknown') -> None:
    """Bound writes by fixed duration buckets, including when replaying a large backlog."""
    if not metric.endswith('_ms') or not values:
        return
    platform, release = operational_metric_cohort(platform, release)
    buckets: dict[int, list[int]] = {}
    for value in values:
        upper = next((bound for bound in OPERATIONAL_LATENCY_BOUNDS_MS if value <= bound), OPERATIONAL_LATENCY_BOUNDS_MS[-1])
        counters = buckets.setdefault(upper, [0, 0, 0])
        counters[0] += 1
        counters[1] += value
        counters[2] = max(counters[2], value)
    connection.executemany('''
        INSERT INTO operational_latency_histograms
          (bucket_start,metric,dimension,platform,release,upper_bound_ms,sample_count,value_total,value_max)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(bucket_start,metric,dimension,platform,release,upper_bound_ms) DO UPDATE SET
          sample_count = operational_latency_histograms.sample_count + excluded.sample_count,
          value_total = operational_latency_histograms.value_total + excluded.value_total,
          value_max = MAX(operational_latency_histograms.value_max,excluded.value_max)
    ''', [(bucket_start,metric,dimension,platform,release,upper,*counters) for upper,counters in buckets.items()])


def record_operational_metric(
    connection: sqlite3.Connection, metric: str, dimension: str, value: int = 1, now_seconds: int | None = None,
    *, platform: str = 'server', release: str = 'unknown'
) -> bool:
    global _last_operational_metric_cleanup_bucket
    normalized = normalize_operational_metric({"metric": metric, "dimension": dimension, "value": value})
    if not normalized:
        return False
    metric, dimension, value = normalized
    now = int(time.time()) if now_seconds is None else int(now_seconds)
    bucket_start = now - now % 3600
    if _last_operational_metric_cleanup_bucket != bucket_start:
        connection.execute(
            "DELETE FROM operational_metrics WHERE bucket_start < ?",
            (now - OPERATIONAL_METRIC_RETENTION_SECONDS,),
        )
        connection.execute('DELETE FROM operational_latency_histograms WHERE bucket_start < ?',
                           (now - OPERATIONAL_METRIC_RETENTION_SECONDS,))
        _last_operational_metric_cleanup_bucket = bucket_start
    connection.execute(
        """
        INSERT INTO operational_metrics (bucket_start, metric, dimension, sample_count, value_total, value_max)
        VALUES (?, ?, ?, 1, ?, ?)
        ON CONFLICT(bucket_start, metric, dimension) DO UPDATE SET
            sample_count = operational_metrics.sample_count + 1,
            value_total = operational_metrics.value_total + excluded.value_total,
            value_max = MAX(operational_metrics.value_max, excluded.value_max)
        """,
        (bucket_start, metric, dimension, value, value),
    )
    record_latency_histogram(connection, bucket_start, metric, dimension, [value], platform, release)
    return True


def record_delivery_latency(connection: sqlite3.Connection, created_at: object, delivered_at: str) -> None:
    try:
        created = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
        delivered = datetime.fromisoformat(delivered_at.replace("Z", "+00:00"))
        latency_ms = max(0, round((delivered - created).total_seconds() * 1000))
    except (TypeError, ValueError):
        return
    try:
        record_operational_metric(connection, "delivery_latency_ms", "realtime", latency_ms)
    except sqlite3.Error:
        pass


def record_delivery_latency_batch(connection: sqlite3.Connection, created_values: list[object], delivered_at: str) -> int:
    """Aggregate many delivery latencies into a single metrics row.

    Replaying a large offline backlog used to write one metric per message, which
    dominated the long-poll cost right when the client needed its events fastest.
    """
    global _last_operational_metric_cleanup_bucket
    try:
        delivered = datetime.fromisoformat(delivered_at.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return 0
    samples: list[int] = []
    for created_at in created_values:
        try:
            created = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
            latency_ms = round((delivered - created).total_seconds() * 1000)
        except (TypeError, ValueError):
            # A legacy timestamp without a time zone cannot be compared to UTC.
            continue
        samples.append(max(0, min(24 * 60 * 60 * 1000, latency_ms)))
    if not samples:
        return 0
    now = int(time.time())
    bucket_start = now - now % 3600
    try:
        if _last_operational_metric_cleanup_bucket != bucket_start:
            connection.execute(
                "DELETE FROM operational_metrics WHERE bucket_start < ?",
                (now - OPERATIONAL_METRIC_RETENTION_SECONDS,),
            )
            connection.execute('DELETE FROM operational_latency_histograms WHERE bucket_start < ?',
                               (now - OPERATIONAL_METRIC_RETENTION_SECONDS,))
            _last_operational_metric_cleanup_bucket = bucket_start
        connection.execute(
            """
            INSERT INTO operational_metrics (bucket_start, metric, dimension, sample_count, value_total, value_max)
            VALUES (?, 'delivery_latency_ms', 'realtime', ?, ?, ?)
            ON CONFLICT(bucket_start, metric, dimension) DO UPDATE SET
                sample_count = operational_metrics.sample_count + excluded.sample_count,
                value_total = operational_metrics.value_total + excluded.value_total,
                value_max = MAX(operational_metrics.value_max, excluded.value_max)
            """,
            (bucket_start, len(samples), sum(samples), max(samples)),
        )
        record_latency_histogram(connection, bucket_start, 'delivery_latency_ms', 'realtime', samples)
    except sqlite3.Error:
        pass
    return len(samples)


def canonical_base64url(value: object, minimum: int, maximum: int) -> tuple[str, bytes] | None:
    encoded = str(value or "").strip()
    if not encoded or not re.fullmatch(r"[A-Za-z0-9_-]+={0,2}", encoded):
        return None
    try:
        raw = base64.urlsafe_b64decode(encoded.rstrip("=") + "=" * (-len(encoded.rstrip("=")) % 4))
    except (ValueError, base64.binascii.Error):
        return None
    if not minimum <= len(raw) <= maximum:
        return None
    return base64.urlsafe_b64encode(raw).decode().rstrip("="), raw


def mls_key_package_expiry(value: object) -> str | None:
    if value:
        try:
            expires = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            if expires.tzinfo is None:
                return None
            expires = expires.astimezone(UTC)
        except ValueError:
            return None
    else:
        expires = datetime.now(UTC) + timedelta(days=7)
    if not datetime.now(UTC) + timedelta(minutes=5) <= expires <= datetime.now(UTC) + timedelta(days=30):
        return None
    return expires.isoformat(timespec="seconds")


def env_flag(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def client_network_address() -> str:
    peer = request.remote_addr or "unknown"
    configured = str(current_app.config.get("TRUSTED_PROXY_CIDRS", "")).split(",")
    try:
        networks = [ipaddress.ip_network(value.strip()) for value in configured if value.strip()]
        address = ipaddress.ip_address(peer)
        if not any(address in network for network in networks):
            return peer
        forwarded = request.headers.get("X-Forwarded-For", "")
        if len(forwarded) > 2048:
            return peer
        for value in reversed(forwarded.split(",")):
            address = ipaddress.ip_address(value.strip())
            if not any(address in network for network in networks):
                return str(address)
    except ValueError:
        pass
    return peer


def rate_limit_subject(scope: str, value: str) -> str:
    secret = str(current_app.config["SECRET_KEY"]).encode()
    return hmac.new(secret, f"{scope}\0{value}".encode(), hashlib.sha256).hexdigest()


def consume_rate_limit(
    connection: sqlite3.Connection,
    scope: str,
    subject: str,
    limit: int,
    window_seconds: int,
    now_seconds: int | None = None,
    *, commit: bool = True,
) -> tuple[bool, int, int]:
    now = int(time.time()) if now_seconds is None else int(now_seconds)
    bucket_start = now - now % window_seconds
    subject_hash = rate_limit_subject(scope, subject)
    row = connection.execute(
        """
        INSERT INTO api_rate_limits (scope, subject_hash, bucket_start, count)
        VALUES (?, ?, ?, 1)
        ON CONFLICT(scope, subject_hash, bucket_start)
        DO UPDATE SET count = api_rate_limits.count + 1
        RETURNING count
        """,
        (scope, subject_hash, bucket_start),
    ).fetchone()
    count = int(row["count"])
    if count == 1:
        connection.execute(
            "DELETE FROM api_rate_limits WHERE scope = ? AND subject_hash = ? AND bucket_start < ?",
            (scope, subject_hash, bucket_start - window_seconds),
        )
    if commit:
        connection.commit()
    retry_after = max(1, bucket_start + window_seconds - now)
    return count <= limit, max(0, limit - count), retry_after


def rate_limit_response(limit: int, remaining: int, retry_after: int) -> tuple[Response, int]:
    response = jsonify({
        "error": "Слишком много запросов. Попробуйте чуть позже",
        "code": "RATE_LIMITED",
        "retry_after": retry_after,
    })
    response.headers["Retry-After"] = str(retry_after)
    response.headers["RateLimit-Limit"] = str(limit)
    response.headers["RateLimit-Remaining"] = str(remaining)
    response.headers["RateLimit-Reset"] = str(retry_after)
    return response, 429


def normalize_reminder(value: object) -> str | None:
    raw = str(value or "").strip()
    if raw.startswith(NEXT_SESSION_REMINDER_PREFIX):
        return raw[:100]
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC).isoformat(timespec="seconds")


def avatar_for(name: str) -> str:
    words = [word for word in re.split(r"\s+", name.strip()) if word]
    return "".join(word[0].upper() for word in words[:2]) or "Т"


def validate_profile_avatar(data: bytes, claimed_type: str) -> tuple[int, int] | None:
    """Decode an avatar fully without changing its original bytes."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(data)) as image:
                actual_type = PROFILE_AVATAR_FORMATS.get(str(image.format or "").upper())
                width, height = (int(value) for value in image.size)
                if actual_type != claimed_type:
                    return None
                if min(width, height) < 1 or max(width, height) > PROFILE_AVATAR_MAX_DIMENSION:
                    return None
                if width * height > PROFILE_AVATAR_MAX_PIXELS:
                    return None
                image.load()
                if actual_type == "image/gif":
                    if not data.endswith(b";"):
                        return None
                    frame_count, decoded_pixels = 1, width * height
                    while True:
                        try:
                            image.seek(frame_count)
                        except EOFError:
                            break
                        frame_count += 1
                        decoded_pixels += image.width * image.height
                        if (frame_count > PROFILE_AVATAR_MAX_GIF_FRAMES
                                or decoded_pixels > PROFILE_AVATAR_MAX_GIF_PIXELS
                                or image.size != (width, height)):
                            return None
                        image.load()
        return width, height
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, OSError, ValueError):
        return None


def parse_profile_avatar_crop(form: Any, dimensions: tuple[int, int]) -> tuple[float, float, float] | None:
    """Validate a square crop expressed in decoded source-image pixels."""
    raw = [form.get("crop_x"), form.get("crop_y"), form.get("crop_size")]
    if all(value in (None, "") for value in raw):
        return None
    if any(value in (None, "") for value in raw):
        raise ValueError("Неполные параметры кадрирования")
    try:
        x, y, size = (float(value) for value in raw)
    except (TypeError, ValueError) as error:
        raise ValueError("Некорректные параметры кадрирования") from error
    width, height = dimensions
    if (not all(math.isfinite(value) for value in (x, y, size)) or size < 1
            or x < 0 or y < 0 or x + size > width + 0.05 or y + size > height + 0.05):
        raise ValueError("Область кадрирования выходит за границы изображения")
    return x, y, min(size, width - x, height - y)


def crop_animated_profile_avatar(data: bytes, crop: tuple[float, float, float]) -> bytes | None:
    """Crop every composited GIF frame while retaining timing and loop metadata."""
    x, y, crop_size = crop
    try:
        with Image.open(BytesIO(data)) as image:
            width, height = image.size
            side = max(1, min(int(round(crop_size)), width, height))
            left = max(0, min(width - side, int(round(x))))
            top = max(0, min(height - side, int(round(y))))
            frame_count = max(1, int(getattr(image, "n_frames", 1)))
            # Bound output work independently of source dimensions. 384px is
            # ample for every avatar surface while even a 512-frame GIF stays
            # below the decoded-pixel guard used by validation.
            output_side = min(384, max(64, int(math.sqrt(PROFILE_AVATAR_CROP_MAX_PIXELS / frame_count))))
            loop = int(image.info.get("loop", 0) or 0)
            frames: list[Image.Image] = []
            durations: list[int] = []
            for frame_index in range(frame_count):
                image.seek(frame_index)
                durations.append(max(0, int(image.info.get("duration", 100) or 0)))
                frame = image.convert("RGBA").crop((left, top, left + side, top + side))
                frames.append(frame.resize((output_side, output_side), Image.Resampling.LANCZOS))

            while frames:
                output = BytesIO()
                frames[0].save(
                    output, format="GIF", save_all=True, append_images=frames[1:],
                    duration=durations, loop=loop, disposal=2, optimize=True,
                )
                encoded = output.getvalue()
                if len(encoded) <= PROFILE_AVATAR_MAX_BYTES:
                    return encoded
                if frames[0].width <= 96:
                    return None
                smaller = max(96, int(frames[0].width * 0.75))
                frames = [frame.resize((smaller, smaller), Image.Resampling.LANCZOS) for frame in frames]
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, OSError, ValueError):
        return None
    return None


def notification_avatar_token(secret: str, user_id: int) -> str:
    return URLSafeTimedSerializer(secret, salt="takt-notification-avatar").dumps({"user_id": int(user_id)})


def notification_avatar_url(secret: str, user_id: int) -> str:
    return f"/api/notification-avatars/{int(user_id)}?token={notification_avatar_token(secret, user_id)}"


@lru_cache(maxsize=256)
def generated_notification_avatar(user_id: int, name: str) -> bytes:
    colors = ((91, 76, 171), (44, 112, 170), (132, 65, 150), (42, 133, 117), (170, 76, 111))
    image = Image.new("RGB", (128, 128), colors[int(user_id) % len(colors)])
    draw = ImageDraw.Draw(image)
    # Match the chat's initials rule: skip decorative symbols within each
    # word so a leading emoji does not turn into a missing-glyph box.
    label = avatar_for(re.sub(r"[^\w\s]|_", "", name))[:2]
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", 48)
    except OSError:
        font = ImageFont.load_default(size=40)
    box = draw.textbbox((0, 0), label, font=font)
    draw.text(((128 - (box[2] - box[0])) / 2, (128 - (box[3] - box[1])) / 2 - box[1]), label, font=font, fill=(255, 255, 255))
    output = BytesIO()
    image.save(output, format="PNG", optimize=True)
    return output.getvalue()


def normalize_username(value: str) -> str:
    return value.strip().lower().lstrip("@")


def valid_username(value: str) -> bool:
    return 3 <= len(value) <= 32 and all(char.isalnum() or char == "_" for char in value)


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        filename = str(current_app.config["DATABASE"])
        worker = current_app.extensions.get('realtime_worker')
        if worker and worker.local() and has_request_context() and request.endpoint in worker.routes:
            g.db_lease, connection = worker.take(filename)
            if connection is not None:
                g.db = connection
                return connection
        connection = sqlite3.connect(filename, factory=RealtimeConnection)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        connection.create_function("takt_casefold", 1, lambda value: str(value or "").casefold(), deterministic=True)
        takt_search.register(connection)
        connection.watch_events(current_app.extensions['event_wakeups'])
        g.db = connection
    return g.db


def close_db(error: BaseException | None = None) -> None:
    connection = g.pop("db", None)
    lease = g.pop("db_lease", None)
    if connection is None:
        return
    worker = current_app.extensions.get('realtime_worker')
    if lease and worker and worker.local() and error is None:
        worker.release(lease, connection)
    else:
        connection.close()


def table_columns(connection: sqlite3.Connection, table: str) -> set[str]:
    return {str(row[1]) for row in connection.execute(f"PRAGMA table_info({table})")}


def sql_statements(script: str) -> list[str]:
    statements: list[str] = []
    pending = ""
    for line in script.splitlines(keepends=True):
        pending += line
        if sqlite3.complete_statement(pending):
            statement = pending.strip()
            if statement:
                statements.append(statement)
            pending = ""
    if pending.strip():
        raise RuntimeError("Incomplete SQLite schema statement")
    return statements


def migrate_database(connection: sqlite3.Connection) -> None:
    if "refresh_version" not in table_columns(connection, "native_push_subscriptions"):
        connection.execute("ALTER TABLE native_push_subscriptions ADD COLUMN refresh_version INTEGER NOT NULL DEFAULT 0")
    if "read_sync" not in table_columns(connection, "native_push_subscriptions"):
        connection.execute("ALTER TABLE native_push_subscriptions ADD COLUMN read_sync INTEGER NOT NULL DEFAULT 0")
    metrics_schema = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='operational_metrics'").fetchone()
    if metrics_schema and 'ui_render_ms' not in metrics_schema[0]:
        connection.execute('ALTER TABLE operational_metrics RENAME TO operational_metrics_v24')
        connection.execute(next(sql for sql in sql_statements(SCHEMA) if sql.startswith('CREATE TABLE IF NOT EXISTS operational_metrics')))
        connection.execute('INSERT INTO operational_metrics SELECT * FROM operational_metrics_v24')
        connection.execute('DROP TABLE operational_metrics_v24')
        connection.execute('CREATE INDEX idx_operational_metrics_metric_bucket ON operational_metrics(metric,bucket_start)')
    for name, definition in (
        ("password_hash", "TEXT"), ("platform_user_id", "TEXT"),
        ("bio", "TEXT NOT NULL DEFAULT ''"), ("last_seen", "TEXT"),
    ):
        if name not in table_columns(connection, "users"):
            connection.execute(f"ALTER TABLE users ADD COLUMN {name} {definition}")
    if "answered_at" not in table_columns(connection, "calls"):
        connection.execute("ALTER TABLE calls ADD COLUMN answered_at TEXT")
    if "joined_at" not in table_columns(connection, "chat_members"):
        connection.execute("ALTER TABLE chat_members ADD COLUMN joined_at TEXT")
    if "trashed_at" not in table_columns(connection, "chat_members"):
        connection.execute("ALTER TABLE chat_members ADD COLUMN trashed_at TEXT")
    if "removed_at" not in table_columns(connection, "chat_members"):
        connection.execute("ALTER TABLE chat_members ADD COLUMN removed_at TEXT")
    for column in ("history_after", "events_after"):
        if column not in table_columns(connection, "chat_members"):
            connection.execute(f"ALTER TABLE chat_members ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0")
    if "saved_owner_id" not in table_columns(connection, "chats"):
        connection.execute("ALTER TABLE chats ADD COLUMN saved_owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE")
    if "feed_key" not in table_columns(connection, "chats"):
        connection.execute("ALTER TABLE chats ADD COLUMN feed_key TEXT")
    connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_feed_key ON chats(feed_key) WHERE feed_key IS NOT NULL")
    if "attachment_id" not in table_columns(connection, "messages"):
        connection.execute("ALTER TABLE messages ADD COLUMN attachment_id INTEGER REFERENCES attachments(id)")
    if "read_at" not in table_columns(connection, "messages"):
        connection.execute("ALTER TABLE messages ADD COLUMN read_at TEXT")
    for name, definition in (
        ("delivered_at", "TEXT"), ("deleted_at", "TEXT"), ("transcript", "TEXT NOT NULL DEFAULT ''"), ("client_id", "TEXT"),
        ("forwarded_from_id", "INTEGER REFERENCES messages(id) ON DELETE SET NULL"),
        ("reply_quote", "TEXT NOT NULL DEFAULT ''"),
    ):
        if name not in table_columns(connection, "messages"):
            connection.execute(f"ALTER TABLE messages ADD COLUMN {name} {definition}")
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_messages_saved_source ON messages(chat_id, forwarded_from_id, id) "
        "WHERE forwarded_from_id IS NOT NULL AND deleted_at IS NULL"
    )
    if "reply_quote" not in table_columns(connection, "drafts"):
        connection.execute("ALTER TABLE drafts ADD COLUMN reply_quote TEXT NOT NULL DEFAULT ''")
    appearance_sql = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='user_appearance_settings'").fetchone()[0]
    if any(choice not in appearance_sql for choice in ("'rose'", "'kda-firestar'", "'aestryon'", "'aurora'")):
        # Preserve every saved preference while widening SQLite's CHECK.
        connection.execute("ALTER TABLE user_appearance_settings RENAME TO user_appearance_settings_v37")
        connection.execute("""CREATE TABLE user_appearance_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL CHECK (theme IN ('dark','graphite','cosmos','kda-firestar','aurora','aestryon','light')),
    message_color TEXT NOT NULL CHECK (message_color IN ('auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum')),
    updated_at TEXT NOT NULL
)""")
        connection.execute("INSERT INTO user_appearance_settings SELECT user_id,theme,message_color,updated_at FROM user_appearance_settings_v37")
        connection.execute("DROP TABLE user_appearance_settings_v37")
    if "client_id" not in table_columns(connection, "attachments"):
        connection.execute("ALTER TABLE attachments ADD COLUMN client_id TEXT")
    if "spoiler" not in table_columns(connection, "attachments"):
        connection.execute("ALTER TABLE attachments ADD COLUMN spoiler INTEGER NOT NULL DEFAULT 0")
    if "width" not in table_columns(connection, "attachments"):
        connection.execute("ALTER TABLE attachments ADD COLUMN width INTEGER")
    if "height" not in table_columns(connection, "attachments"):
        connection.execute("ALTER TABLE attachments ADD COLUMN height INTEGER")
    if "claim_id" not in table_columns(connection, "mls_key_packages"):
        connection.execute("ALTER TABLE mls_key_packages ADD COLUMN claim_id TEXT")
    for name, definition in (
        ("revoked_at", "TEXT"),
        ("revoked_by", "INTEGER REFERENCES users(id) ON DELETE SET NULL"),
        ("use_count", "INTEGER NOT NULL DEFAULT 0"),
    ):
        if name not in table_columns(connection, "chat_invites"):
            connection.execute(f"ALTER TABLE chat_invites ADD COLUMN {name} {definition}")
    realtime_schema = connection.execute(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'realtime_events'"
    ).fetchone()
    if realtime_schema and "'delivery'" not in str(realtime_schema[0] or ""):
        connection.execute("DROP INDEX IF EXISTS idx_realtime_events_user_cursor")
        connection.execute("DROP INDEX IF EXISTS idx_realtime_events_created")
        connection.execute("ALTER TABLE realtime_events RENAME TO realtime_events_v21")
        connection.execute(
            """
            CREATE TABLE realtime_events (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK (kind IN ('message', 'chat', 'delivery', 'read', 'typing', 'presence', 'call')),
                payload TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            )
            """
        )
        connection.execute(
            "INSERT INTO realtime_events (id, user_id, chat_id, kind, payload, created_at) "
            "SELECT id, user_id, chat_id, kind, payload, created_at FROM realtime_events_v21"
        )
        connection.execute("DROP TABLE realtime_events_v21")
        connection.execute("CREATE INDEX idx_realtime_events_user_cursor ON realtime_events(user_id, id)")
        connection.execute("CREATE INDEX idx_realtime_events_created ON realtime_events(created_at)")
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform ON users(platform_user_id) WHERE platform_user_id IS NOT NULL"
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_saved_owner ON chats(saved_owner_id) WHERE saved_owner_id IS NOT NULL"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_chat_members_user_visibility ON chat_members(user_id, removed_at, trashed_at, chat_id)"
    )
    # Only the latest ordinary notification represents a chat. A user may
    # have set several reminders in it, including before this upgrade.
    active_index = connection.execute(
        "SELECT sql FROM sqlite_schema WHERE type='index' AND name='idx_inbox_one_active_chat'"
    ).fetchone()
    if active_index and "'reminder'" not in active_index[0]:
        connection.execute("DROP INDEX idx_inbox_one_active_chat")
    if not active_index:
        connection.execute(
            """
            DELETE FROM inbox_items
            WHERE status = 'active' AND kind <> 'reminder' AND id NOT IN (
                SELECT MAX(id) FROM inbox_items WHERE status = 'active' AND kind <> 'reminder'
                GROUP BY user_id, chat_id
            )
            """
        )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_one_active_chat ON inbox_items(user_id, chat_id) "
        "WHERE status = 'active' AND kind <> 'reminder'"
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client ON messages(sender_id, client_id) WHERE client_id IS NOT NULL"
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_uploader_client ON attachments(uploader_id, client_id) WHERE client_id IS NOT NULL"
    )
    connection.execute(
        "INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position) SELECT id, attachment_id, 0 FROM messages WHERE attachment_id IS NOT NULL"
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_mls_key_package_claim ON mls_key_packages(claimed_by_device_id, claim_id, device_id) WHERE claim_id IS NOT NULL"
    )


def init_database(app: Flask) -> None:
    database = Path(str(app.config["DATABASE"]))
    database.parent.mkdir(parents=True, exist_ok=True)
    Path(str(app.config["UPLOAD_FOLDER"])).mkdir(parents=True, exist_ok=True)
    database_existed = database.is_file() and database.stat().st_size > 0
    connection = sqlite3.connect(database)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        current_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        if current_version > DATABASE_SCHEMA_VERSION:
            raise RuntimeError(
                f"Database schema v{current_version} is newer than this Takt release (v{DATABASE_SCHEMA_VERSION})"
            )
        if database_existed and current_version < DATABASE_SCHEMA_VERSION:
            backup_folder = Path(str(app.config["BACKUP_FOLDER"]))
            backup_folder.mkdir(parents=True, exist_ok=True)
            try:
                os.chmod(backup_folder, 0o700)
            except OSError:
                pass
            backup_name = (
                f"pre-migration-v{current_version}-to-v{DATABASE_SCHEMA_VERSION}-"
                f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:8]}.sqlite3"
            )
            create_sqlite_snapshot(connection, backup_folder / backup_name)

        had_chat_read_state = connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chat_read_state'"
        ).fetchone() is not None
        connection.execute("BEGIN IMMEDIATE")
        for statement in sql_statements(SCHEMA + takt_account.SCHEMA + takt_identity.SCHEMA + takt_breach.SCHEMA + takt_admin.SCHEMA):
            connection.execute(statement)
        migrate_database(connection)
        takt_push_queue.ensure_schema(connection)
        takt_calls.ensure_schema(connection)
        for statement in sql_statements(RETENTION_SCHEMA):
            connection.execute(statement)
        had_search_index = connection.execute("SELECT 1 FROM sqlite_schema WHERE name = 'message_search'").fetchone()
        for statement in sql_statements(takt_search.SCHEMA):
            connection.execute(statement)
        if not had_search_index:
            connection.execute('INSERT OR IGNORE INTO message_search_dirty SELECT id FROM messages')
        if app.config["DEMO_MODE"]:
            seed_database(connection)
        else:
            remove_test_companion_from_production(connection)
        # Prefer a visible admin, then insertion order (the creator came
        # first). Never promote ordinary members of a legacy orphaned group.
        connection.execute("""
            INSERT INTO group_policy(chat_id, owner_id)
            SELECT c.id, cm.user_id FROM chats c JOIN chat_members cm ON cm.rowid = (
                SELECT first.rowid FROM chat_members first WHERE first.chat_id = c.id
                  AND first.role='admin' AND first.removed_at IS NULL
                ORDER BY first.trashed_at IS NOT NULL, first.rowid LIMIT 1
            ) WHERE c.kind='group' AND c.feed_key IS NULL
              AND NOT EXISTS (SELECT 1 FROM group_policy p WHERE p.chat_id=c.id)
        """)
        if not had_chat_read_state:
            connection.execute(
                """
                INSERT OR IGNORE INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
                SELECT cm.user_id, cm.chat_id, COALESCE(MAX(m.id), 0), ?
                FROM chat_members cm LEFT JOIN messages m ON m.chat_id = cm.chat_id
                GROUP BY cm.user_id, cm.chat_id
                """,
                (utc_now(),),
            )
        while takt_search.refresh(connection, 1000):
            pass
        connection.execute(
            "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
            (DATABASE_SCHEMA_VERSION, "0048_group_policy", utc_now()),
        )
        connection.execute(f"PRAGMA user_version = {DATABASE_SCHEMA_VERSION}")
        connection.execute("PRAGMA optimize")
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def remove_test_companion_from_production(connection: sqlite3.Connection) -> None:
    companion = connection.execute(
        "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
    ).fetchone()
    if not companion:
        return

    companion_id = int(companion[0])
    direct_chats = connection.execute(
        """
        SELECT c.id FROM chats c
        JOIN chat_members companion_member
          ON companion_member.chat_id = c.id AND companion_member.user_id = ?
        WHERE c.kind = 'direct'
        """,
        (companion_id,),
    ).fetchall()
    for chat in direct_chats:
        connection.execute("DELETE FROM chats WHERE id = ?", (int(chat[0]),))

    companion_messages = connection.execute(
        "SELECT id FROM messages WHERE sender_id = ?", (companion_id,)
    ).fetchall()
    if companion_messages:
        message_ids = [int(message[0]) for message in companion_messages]
        placeholders = ",".join("?" for _ in message_ids)
        connection.execute(
            f"UPDATE messages SET reply_to_id = NULL WHERE reply_to_id IN ({placeholders})",
            message_ids,
        )
        connection.execute(
            f"DELETE FROM messages WHERE id IN ({placeholders})",
            message_ids,
        )

    connection.execute("DELETE FROM chat_members WHERE user_id = ?", (companion_id,))
    has_uploads = connection.execute(
        "SELECT 1 FROM attachments WHERE uploader_id = ? LIMIT 1", (companion_id,)
    ).fetchone()
    if not has_uploads:
        connection.execute("DELETE FROM users WHERE id = ?", (companion_id,))


def seed_database(connection: sqlite3.Connection) -> None:
    now = utc_now()
    if connection.execute("SELECT 1 FROM users LIMIT 1").fetchone():
        connection.execute(
            "UPDATE users SET password_hash = COALESCE(password_hash, ?), last_seen = COALESCE(last_seen, ?) WHERE platform_user_id IS NULL AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)",
            (generate_password_hash("demo12345"), now),
        )
        return
    demo_hash = generate_password_hash("demo12345")
    connection.executemany(
        "INSERT INTO users (id, username, display_name, avatar, password_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (1, "alexey", "Алексей Соколов", "АС", demo_hash, now, now),
            (2, "anton", "Антон", "А", demo_hash, now, now),
            (3, "mama", "Мама", "М", demo_hash, now, now),
            (4, "sergey", "Сергей", "С", demo_hash, now, now),
            (5, "andrey", "Андрей", "А", demo_hash, now, now),
        ],
    )
    connection.executemany(
        "INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (1, "Личный диалог", "direct", "А", "blue", now),
            (2, "Семья", "group", "С", "peach", now),
            (3, "Рабочая группа", "group", "РГ", "lilac", now),
            (4, "Дизайн‑проект", "group", "ДП", "mint", now),
            (5, "Маркетинг", "group", "М", "blue", now),
        ],
    )
    memberships = [
        (1, 1, "member"), (1, 2, "member"), (2, 1, "admin"), (2, 3, "member"),
        (3, 1, "admin"), (3, 2, "member"), (3, 4, "admin"),
        (4, 1, "admin"), (4, 5, "member"), (5, 1, "admin"), (5, 4, "member"),
    ]
    connection.executemany(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
        [(chat_id, user_id, role, now) for chat_id, user_id, role in memberships],
    )
    connection.executemany(
        "INSERT INTO messages (id, chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (1, 1, 2, "Доброе утро! Я сверил цифры по августу. Сможешь сегодня прислать итоговую таблицу?", "text", None, now),
            (2, 1, 1, "Да, отправлю после финальной сверки.", "text", 1, now),
            (3, 1, 2, "Проверь, пожалуйста, ещё вкладку с расходами. Если всё сходится, отправь финальную версию до пяти.", "voice", None, now),
            (4, 2, 3, "Окей, тогда собираемся завтра в 19:00.", "text", None, now),
            (5, 3, 4, "Встречу перенесли на четверг, 16:30. Финальный макет лежит в файлах.", "text", None, now),
            (6, 4, 5, "Согласен с правками. Обновлю макет после обеда.", "text", None, now),
            (7, 5, 4, "План встречи готов, приглашения отправлены.", "text", None, now),
        ],
    )
    connection.executemany(
        "INSERT INTO inbox_items (id, user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)",
        [(1, 1, 1, 1, "reply", now), (2, 1, 3, 5, "summary", now),
         (3, 1, 2, 4, "call", now), (4, 1, 4, 6, "later", now)],
    )


def current_user_id() -> int | None:
    value = session.get("user_id")
    return value if isinstance(value, int) and session.get("auth_version") == 1 else None


def establish_session(user_id: int, device_id: str | None = None) -> str:
    # Only an actual successful login can reactivate a revoked device. Old cookies stay revoked.
    connection = get_db()
    if not connection.in_transaction:
        connection.execute("BEGIN IMMEDIATE")
    device_id = request.headers.get("X-Takt-Device-Id", "") if device_id is None else device_id
    owner = connection.execute("SELECT user_id FROM app_sessions WHERE id = ?", (device_id,)).fetchone()
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", device_id) or (owner and owner["user_id"] != user_id):
        device_id = "session-" + secrets.token_urlsafe(24)
    connection.execute("UPDATE app_session_bindings SET revoked_at = ? WHERE device_id = ? AND user_id = ?",
                       (utc_now(), device_id, user_id))
    connection.execute("UPDATE app_sessions SET revoked_at = NULL WHERE id = ? AND user_id = ?", (device_id, user_id))
    connection.execute("""INSERT OR IGNORE INTO pending_login_alerts(binding)
        SELECT token_hash FROM app_session_bindings WHERE user_id=? AND revoked_at IS NULL
        AND COALESCE((SELECT alerts FROM login_protection WHERE user_id=?),1)=1""", (user_id, user_id))
    session.clear()
    session["user_id"] = user_id
    session["auth_version"] = 1
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    token_hash = hashlib.sha256(session["csrf_token"].encode()).hexdigest()
    connection.execute("INSERT INTO app_session_bindings(token_hash, user_id, device_id, created_at) VALUES (?, ?, ?, ?)",
                       (token_hash, user_id, device_id, utc_now()))
    touch_app_session(connection, user_id)
    connection.commit()
    return str(session["csrf_token"])


def request_device_id() -> str:
    if current_user_id() is not None and session.get("csrf_token"):
        token_hash = hashlib.sha256(str(session["csrf_token"]).encode()).hexdigest()
        cached = getattr(g, "device_binding", None)
        if cached is not None and cached[0] == token_hash:
            bound_id = cached[1]
        else:
            bound = get_db().execute("SELECT device_id FROM app_session_bindings WHERE token_hash = ? AND user_id = ?",
                                     (token_hash, current_user_id())).fetchone()
            bound_id = str(bound["device_id"]) if bound else ""
            g.device_binding = (token_hash, bound_id)
        if bound_id:
            return bound_id
    value = request.headers.get("X-Takt-Device-Id", "")
    return value if re.fullmatch(r"[A-Za-z0-9_-]{16,80}", value) else ""


def touch_app_session(connection: sqlite3.Connection, user_id: int, renew: bool = False) -> dict[str, Any] | None:
    device_id = request_device_id()
    if not device_id:
        return None
    token_hash = hashlib.sha256(str(session.get("csrf_token", "")).encode()).hexdigest()
    binding = connection.execute("SELECT revoked_at FROM app_session_bindings WHERE token_hash = ?", (token_hash,)).fetchone()
    if binding and binding["revoked_at"]:
        return {"id": device_id, "revoked": True}
    if binding is None:
        connection.execute("INSERT OR IGNORE INTO app_session_bindings(token_hash, user_id, device_id, created_at) VALUES (?, ?, ?, ?)",
                           (token_hash, user_id, device_id, utc_now()))
    existing = connection.execute(
        "SELECT revoked_at, last_seen, label, public_key FROM app_sessions WHERE id = ? AND user_id = ?", (device_id, user_id)
    ).fetchone()
    if existing and existing["revoked_at"]:
        return {"id": device_id, "revoked": True}
    now = utc_now()
    label = request.headers.get("X-Takt-Device-Label", existing["label"] if existing else "Браузер").strip()[:80] or "Браузер"
    public_key = request.headers.get("X-Takt-Device-Key", existing["public_key"] if existing else "").strip()[:2000]
    # Revocation is read on every request; only non-security heartbeat writes are coalesced.
    cutoff = (datetime.now(UTC) - timedelta(seconds=30)).isoformat(timespec="seconds")
    if existing and existing["last_seen"] >= cutoff and existing["label"] == label and existing["public_key"] == public_key:
        return {"id": device_id, "revoked": False}
    if (binding is not None and existing and existing["label"] == label and existing["public_key"] == public_key
            and not connection.in_transaction):
        # last_seen is advisory. A busy writer must not block message/state
        # reads just to refresh it. Session revocation was still checked above;
        # creation, renewal and metadata changes keep the durable write path.
        wait_ms = int(connection.execute("PRAGMA busy_timeout").fetchone()[0])
        try:
            connection.execute("PRAGMA busy_timeout = 0")
            connection.execute("UPDATE app_sessions SET last_seen = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
                               (now, device_id, user_id))
        except sqlite3.OperationalError as error:
            connection.rollback()
            if (getattr(error, "sqlite_errorcode", 0) & 0xff) != sqlite3.SQLITE_BUSY:
                raise
        finally:
            connection.execute(f"PRAGMA busy_timeout = {wait_ms}")
        return {"id": device_id, "revoked": False}
    connection.execute(
        """
        INSERT INTO app_sessions (id, user_id, label, public_key, created_at, last_seen, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET label = excluded.label, public_key = excluded.public_key,
            last_seen = excluded.last_seen
        WHERE app_sessions.user_id = excluded.user_id AND app_sessions.revoked_at IS NULL
        """,
        (device_id, user_id, label, public_key, now, now),
    )
    return {"id": device_id, "revoked": False}


def reactivate_due_inbox(connection: sqlite3.Connection, user_id: int) -> int:
    now = utc_now()
    if not connection.execute(
        "SELECT 1 FROM inbox_items WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL "
        "AND remind_at NOT LIKE ? AND remind_at <= ? LIMIT 1",
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%", now),
    ).fetchone():
        return 0
    return connection.execute(
        """
        UPDATE inbox_items SET status = 'active', kind = 'reminder', remind_at = NULL
        WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL
          AND remind_at NOT LIKE ? AND remind_at <= ?
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%", now),
    ).rowcount


def reactivate_next_session_inbox(connection: sqlite3.Connection, user_id: int) -> int:
    return connection.execute(
        """
        UPDATE inbox_items SET status = 'active', kind = 'reminder', remind_at = NULL
        WHERE user_id = ? AND status = 'later' AND remind_at LIKE ?
        """,
        (user_id, f"{NEXT_SESSION_REMINDER_PREFIX}%"),
    ).rowcount


def session_binding() -> tuple[str, str]:
    return hashlib.sha256(str(session.get("csrf_token", "")).encode()).hexdigest(), request_device_id()


def session_credentials_revoked(connection: sqlite3.Connection, user_id: int, *, binding: tuple[str, str] | None = None) -> bool:
    """Recheck an in-flight request without renewing or changing its session."""
    token_hash, device_id = binding or session_binding()
    return connection.execute(
        """SELECT 1 FROM account_security WHERE user_id=? AND deleted_at IS NOT NULL
           UNION ALL SELECT 1 FROM app_session_bindings WHERE token_hash=? AND user_id=? AND revoked_at IS NOT NULL
           UNION ALL SELECT 1 FROM app_sessions WHERE id=? AND user_id=? AND revoked_at IS NOT NULL LIMIT 1""",
        (user_id, token_hash, user_id, device_id, user_id),
    ).fetchone() is not None


def login_required(view: F) -> F:
    @wraps(view)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        if current_user_id() is None:
            return jsonify({"error": "Войдите в Такт", "code": "AUTH_REQUIRED"}), 401
        if get_db().execute("SELECT 1 FROM account_security WHERE user_id=? AND deleted_at IS NOT NULL", (int(current_user_id()),)).fetchone():
            return jsonify({"error": "Аккаунт удалён", "code": "SESSION_REVOKED"}), 401
        device_id = request_device_id()
        if device_id:
            connection = get_db()
            tracked = connection.execute(
                "SELECT revoked_at FROM app_sessions WHERE id = ? AND user_id = ?",
                (device_id, int(current_user_id())),
            ).fetchone()
            if tracked and tracked["revoked_at"]:
                return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
            device = touch_app_session(connection, int(current_user_id()))
            connection.commit()
            if device and device["revoked"]:
                return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        return view(*args, **kwargs)
    return wrapped  # type: ignore[return-value]


def csrf_required(view: F) -> F:
    @wraps(view)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        expected = str(session.get("csrf_token", ""))
        received = request.headers.get("X-CSRF-Token", "")
        if not expected or not hmac.compare_digest(expected, received):
            return jsonify({"error": "Сеанс устарел. Обновите страницу", "code": "CSRF"}), 403
        return view(*args, **kwargs)
    return wrapped  # type: ignore[return-value]


def serialize_user(row: sqlite3.Row) -> dict[str, Any]:
    keys = set(row.keys())
    return {
        "id": row["id"], "username": row["username"], "display_name": row["display_name"],
        "avatar": row["avatar"], "bio": row["bio"] if "bio" in keys else "",
    }


def unlink_if_available(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        # A response may still be streaming the previous image on Windows.
        pass


def save_uploaded_file_once(upload: Any, target: Path, limit: int) -> int:
    """Publish complete bytes once; concurrent retries must not truncate the winner."""
    with tempfile.NamedTemporaryFile(prefix=f".{target.name}.", suffix=".upload", dir=target.parent, delete=False) as staging:
        temporary = Path(staging.name)
    try:
        with temporary.open("wb") as staging:
            upload.save(staging)
            staging.flush()
        size = temporary.stat().st_size
        if size > limit:
            raise OverflowError("uploaded file exceeds limit")
        try:
            os.link(temporary, target)
        except FileExistsError:
            if target.stat().st_size != size:
                raise FileExistsError("retry differs from published attachment") from None
            with temporary.open("rb") as candidate, target.open("rb") as published:
                if hashlib.file_digest(candidate, "sha256").digest() != hashlib.file_digest(published, "sha256").digest():
                    raise FileExistsError("retry differs from published attachment") from None
        return size
    finally:
        unlink_if_available(temporary)


def event_payload_json(payload: dict[str, Any]) -> str:
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(serialized) <= 12000:
        return serialized
    if payload.get("action") == "draft-changed":
        # A partial draft must never be accepted as editable authoritative text.
        return json.dumps({"action": "draft-changed", "requires_history": True,
                           "reply_to_id": payload.get("reply_to_id"), "updated_at": payload.get("updated_at")},
                          ensure_ascii=False, separators=(",", ":"))
    # A large album/reply is a history refresh hint, never a truncated JSON
    # document that would pin every device to the same failing event cursor.
    compact = {"requires_history": True}
    text_fields = ("sender", "body", "kind", "avatar_url", "action", "call_id", "status", "mode", "client_id")
    for key in ("message_id", "sender_id", "user_id", "reply_to_id", *text_fields,
                "attachments_updated", "initiator_id", "signal_id", "mentioned"):
        value = payload.get(key)
        if isinstance(value, str) and key in text_fields:
            compact[key] = message_preview_slice(value, 200) if key == "body" else value[:80 if key == "client_id" else 200]
        elif isinstance(value, (int, bool)) or (value is None and key in payload):
            compact[key] = value
    return json.dumps(compact, ensure_ascii=False, separators=(",", ":"))


def emit_chat_event(
    connection: sqlite3.Connection, chat_id: int, kind: str, payload: dict[str, Any], excluded_user_id: int | None = None,
    *, mentions_body: str | None = None
) -> None:
    members = connection.execute(
        "SELECT cm.user_id,cm.history_after,u.username FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL"
        if mentions_body is not None else "SELECT user_id,history_after FROM chat_members WHERE chat_id = ? AND trashed_at IS NULL AND removed_at IS NULL",
        (chat_id,),
    ).fetchall()
    if not members:
        return
    created_at = utc_now()
    variants: dict[tuple[bool, bool], str] = {}
    message_id = payload.get("message_id") or payload.get("last_read_message_id")
    reply_to = payload.get("reply_to_id")
    events = []
    for member in members:
        user_id = int(member["user_id"])
        floor = member["history_after"]
        if user_id == excluded_user_id or (message_id and message_id <= floor):
            continue
        hidden_reply = bool(reply_to and reply_to <= floor)
        mentioned = mentions_body is not None and mentions_username(mentions_body, str(member["username"]))
        variant = (hidden_reply, mentioned)
        if variant not in variants:
            visible = dict(payload)
            if hidden_reply:
                visible.pop("reply_to_id", None)
                visible.pop("reply", None)
            if mentions_body is not None:
                visible["mentioned"] = mentioned
            variants[variant] = event_payload_json(visible)
        serialized = variants[variant]
        events.append((user_id, chat_id, kind, serialized, created_at))
    connection.executemany(
        "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)", events,
    )


def emit_draft_event(connection: sqlite3.Connection, user_id: int, chat_id: int, body: str = "", reply_to_id: int | None = None, reply_quote: str = "") -> int:
    updated_at = utc_now()
    result = connection.execute(
        "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'chat', ?, ?)",
        (user_id, chat_id, event_payload_json({"action": "draft-changed", "body": body,
                                                "reply_to_id": reply_to_id, "reply_quote": reply_quote, "updated_at": updated_at}), updated_at),
    )

    return int(result.lastrowid)


def emit_presence_event(connection: sqlite3.Connection, user_id: int, online: bool = True) -> None:
    user = connection.execute("SELECT display_name FROM users WHERE id = ?", (user_id,)).fetchone()
    memberships = connection.execute(
        """
        SELECT other.user_id, other.chat_id FROM chat_members mine
        JOIN chat_members other ON other.chat_id = mine.chat_id AND other.user_id != mine.user_id
        WHERE mine.user_id = ? AND mine.trashed_at IS NULL AND mine.removed_at IS NULL
          AND other.trashed_at IS NULL AND other.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM user_blocks b
            WHERE (b.blocker_id = mine.user_id AND b.blocked_id = other.user_id)
               OR (b.blocked_id = mine.user_id AND b.blocker_id = other.user_id))
        """, (user_id,),
    ).fetchall()
    now = utc_now()
    payload = json.dumps({"user_id": user_id, "name": user["display_name"] if user else "", "online": online, "last_seen": now}, ensure_ascii=False)
    connection.executemany(
        "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'presence', ?, ?)",
        [(int(item["user_id"]), int(item["chat_id"]), payload, now) for item in memberships],
    )


def appearance_for_user(connection: sqlite3.Connection, user_id: int) -> dict[str, str | None]:
    appearance = connection.execute(
        "SELECT theme, message_color, updated_at FROM user_appearance_settings WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    return {
        "theme": str(appearance["theme"]) if appearance else None,
        "message_color": str(appearance["message_color"]) if appearance else None,
        "updated_at": str(appearance["updated_at"]) if appearance else None,
    }


def ensure_saved_chat(connection: sqlite3.Connection, user_id: int) -> int:
    saved = connection.execute(
        "SELECT id FROM chats WHERE saved_owner_id = ?", (user_id,),
    ).fetchone()
    if not saved:
        created_at = utc_now()
        cursor = connection.execute(
            """INSERT OR IGNORE INTO chats
               (title, kind, avatar, accent, saved_owner_id, created_at)
               VALUES (?, 'direct', '★', 'lilac', ?, ?)""",
            (SAVED_CHAT_TITLE, user_id, created_at),
        )
        saved = connection.execute(
            "SELECT id FROM chats WHERE saved_owner_id = ?", (user_id,),
        ).fetchone()
        if not saved and cursor.lastrowid:
            saved = {"id": int(cursor.lastrowid)}
    if not saved:
        raise RuntimeError("Не удалось создать чат «Избранное»")
    chat_id = int(saved["id"])
    membership = connection.execute(
        "SELECT role, trashed_at, removed_at FROM chat_members WHERE chat_id = ? AND user_id = ?", (chat_id, user_id),
    ).fetchone()
    if membership and membership["role"] == "admin" and membership["trashed_at"] is None and membership["removed_at"] is None:
        return chat_id
    now = utc_now()
    connection.execute(
        """INSERT INTO chat_members (chat_id, user_id, role, joined_at, trashed_at, removed_at)
           VALUES (?, ?, 'admin', ?, NULL, NULL)
           ON CONFLICT(chat_id, user_id) DO UPDATE SET
             role = 'admin', trashed_at = NULL, removed_at = NULL""",
        (chat_id, user_id, now),
    )
    return chat_id


def notify_chat_members(connection: sqlite3.Connection, chat_id: int, message_id: int, sender_id: int, created_at: str) -> None:
    connection.execute(
        """
        INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
        SELECT cm.user_id, ?, ?, 'reply', 'active', ?
        FROM chat_members cm
        JOIN chats c ON c.id = cm.chat_id
        JOIN users recipient ON recipient.id = cm.user_id
        JOIN messages incoming ON incoming.id = ?
        LEFT JOIN messages quoted ON quoted.id = incoming.reply_to_id AND quoted.id>cm.history_after
        WHERE cm.chat_id = ? AND cm.user_id != ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
          AND c.feed_key IS NULL
          AND (
              c.kind = 'direct'
              OR quoted.sender_id = cm.user_id
              OR instr(lower(incoming.body), '@' || lower(recipient.username)) > 0
          )
        ON CONFLICT(user_id, chat_id) WHERE status = 'active' AND kind <> 'reminder'
        DO UPDATE SET message_id = excluded.message_id, kind = excluded.kind,
                      created_at = excluded.created_at, remind_at = NULL, note = ''
        """,
        (chat_id, message_id, created_at, message_id, chat_id, sender_id),
    )
    sender = connection.execute("SELECT display_name FROM users WHERE id = ?", (sender_id,)).fetchone()
    message = connection.execute(message_select("m.id = ?", for_event=True), (message_id,)).fetchone()
    raw_body = str(message["body"] if message else "")
    media = provider_media_from_body(raw_body)
    body = system_event_label(raw_body) or ("Стикер" if media and media["kind"] == "sticker" else "GIF" if media else message_preview_slice(raw_body))
    serialized_message = serialize_message(message, sender_id) if message else None
    event_payload: dict[str, Any] = {
        "message_id": message_id, "sender_id": sender_id,
        "client_id": serialized_message["client_id"] if serialized_message else None,
        "sender": sender["display_name"] if sender else "", "body": body,
        "avatar_url": notification_avatar_url(str(current_app.config["SECRET_KEY"]), sender_id),
        "kind": serialized_message["kind"] if serialized_message else "text",
        "avatar": serialized_message["avatar"] if serialized_message else "",
        "attachment": serialized_message["attachment"] if serialized_message else None,
        "attachments": serialized_message["attachments"] if serialized_message else [],
        "media": serialized_message["media"] if serialized_message else media,
    }
    if raw_body != body and not media and not system_event_label(raw_body):
        event_payload["requires_history"] = True
    # The quote travels with the event so a client can show the reply context in the
    # very first paint instead of after the authoritative history request lands.
    quoted = serialized_message["reply"] if serialized_message else None
    if quoted:
        event_payload["reply_to_id"] = quoted["id"]
        event_payload["reply"] = {
            "id": quoted["id"], "sender": str(quoted.get("sender") or ""),
            "quote": str(quoted.get("quote") or ""),
            "body": message_preview_slice(quoted.get("body")),
            "attachment": quoted.get("attachment"), "attachments": quoted.get("attachments") or [],
            "media": quoted.get("media"),
        }
    # Events synchronize every session, including the author's other devices.
    # Inbox entries and push delivery still target recipients only.
    emit_chat_event(connection, chat_id, "message", event_payload, mentions_body=raw_body)


def valid_push_key(value: str, max_length: int = 256) -> bool:
    return 16 <= len(value) <= max_length and re.fullmatch(r"[A-Za-z0-9_-]+", value) is not None


def valid_push_endpoint(value: str) -> bool:
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    hostname = str(parsed.hostname or "").lower()
    allowed = (
        hostname in {"fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"}
        or hostname.endswith(".notify.windows.com")
        or hostname.endswith(".push.apple.com")
    )
    return bool(parsed.scheme == "https" and allowed and not parsed.username and not parsed.password and len(value) <= 2000)


def quiet_hours_active(settings: sqlite3.Row, instant: datetime | None = None) -> bool:
    if not int(settings["quiet_enabled"] or 0):
        return False
    try:
        timezone = ZoneInfo(str(settings["timezone"] or "UTC"))
        current = (instant or datetime.now(UTC)).astimezone(timezone)
        start_hour, start_minute = (int(part) for part in str(settings["quiet_start"]).split(":"))
        end_hour, end_minute = (int(part) for part in str(settings["quiet_end"]).split(":"))
    except (ValueError, ZoneInfoNotFoundError):
        return False
    current_minutes = current.hour * 60 + current.minute
    start = start_hour * 60 + start_minute
    end = end_hour * 60 + end_minute
    if start == end:
        return True
    return start <= current_minutes < end if start < end else current_minutes >= start or current_minutes < end


def mentions_username(body: str, username: str) -> bool:
    if not username:
        return False
    return re.search(rf"(?:^|[^\w])@{re.escape(username)}(?![\w])", body, flags=re.IGNORECASE) is not None


def unread_count_for_user(connection: sqlite3.Connection, user_id: int) -> int:
    row = connection.execute(
        """
        SELECT COUNT(*) AS total
        FROM messages message
        JOIN chat_members membership ON membership.chat_id = message.chat_id AND membership.user_id = ?
          AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
        WHERE message.sender_id != ? AND message.deleted_at IS NULL
          AND message.id > MAX(membership.history_after, COALESCE((
            SELECT state.last_read_message_id FROM chat_read_state state
            WHERE state.user_id = ? AND state.chat_id = message.chat_id
          ), 0))
        """,
        (user_id, user_id, user_id),
    ).fetchone()
    return int(row["total"] if row else 0)


def push_configured(config: dict[str, Any]) -> bool:
    return bool(
        webpush_send
        and str(config.get("VAPID_PUBLIC_KEY") or "").strip()
        and str(config.get("VAPID_PRIVATE_KEY") or "").strip()
    )


_firebase_apps: dict[str, Any] = {}
_firebase_apps_lock = threading.Lock()


def firebase_service_account(config: dict[str, Any]) -> dict[str, Any] | None:
    encoded = str(config.get("FCM_SERVICE_ACCOUNT_B64") or "").strip()
    if not encoded:
        return None
    try:
        decoded = base64.b64decode(encoded, validate=True)
        account = json.loads(decoded.decode("utf-8"))
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(account, dict):
        return None
    required = ("project_id", "client_email", "private_key")
    return account if all(str(account.get(field) or "").strip() for field in required) else None


def fcm_configured(config: dict[str, Any]) -> bool:
    return bool(firebase_admin and firebase_credentials and firebase_messaging and firebase_service_account(config))


def firebase_app_for_config(config: dict[str, Any]) -> Any:
    if not fcm_configured(config):
        raise RuntimeError("Firebase Cloud Messaging is not configured")
    account = firebase_service_account(config)
    assert account is not None
    fingerprint = hashlib.sha256(str(config["FCM_SERVICE_ACCOUNT_B64"]).encode()).hexdigest()[:20]
    with _firebase_apps_lock:
        cached = _firebase_apps.get(fingerprint)
        if cached is not None:
            return cached
        application = firebase_admin.initialize_app(
            firebase_credentials.Certificate(account),
            {"projectId": str(account["project_id"]), "httpTimeout": 6},
            name=f"takt-fcm-{fingerprint}",
        )
        _firebase_apps[fingerprint] = application
        return application


def valid_fcm_token(value: str) -> bool:
    return bool(32 <= len(value) <= 4096 and re.fullmatch(r"[A-Za-z0-9_.:\-=]+", value))


def send_fcm_push(config: dict[str, Any], token: str, payload: dict[str, Any]) -> None:
    if not valid_fcm_token(token):
        raise ValueError("Invalid FCM token")
    data = {str(key): str(value) for key, value in payload.items() if value is not None}
    if data.get("type") in {"call_ring", "call_cancel"}:
        collapse_key = f"call-{data['alert_id']}"
    else:
        category = {"read_sync": "read", "reaction": "reaction"}.get(data.get("type"), "chat")
        collapse_key = f"{category}-{data.get('chat_id', 'general')}"
    message = firebase_messaging.Message(
        token=token,
        data=data,
        android=firebase_messaging.AndroidConfig(
            priority="high",
            ttl=timedelta(seconds=max(0, min(86400, int(config.get("PUSH_TTL_SECONDS", 86400))))),
            collapse_key=collapse_key,
        ),
    )
    firebase_messaging.send(message, app=firebase_app_for_config(config))


def send_web_push(config: dict[str, Any], subscription: sqlite3.Row | dict[str, Any], payload: dict[str, Any]) -> None:
    if not push_configured(config):
        raise RuntimeError("Web Push is not configured")
    webpush_send(
        subscription_info={
            "endpoint": str(subscription["endpoint"]),
            "keys": {"p256dh": str(subscription["p256dh"]), "auth": str(subscription["auth"])},
        },
        data=json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        vapid_private_key=str(config["VAPID_PRIVATE_KEY"]),
        vapid_claims={"sub": str(config.get("VAPID_SUBJECT") or "mailto:notifications@aestryon.com")},
        ttl=max(0, min(60, int(config.get("PUSH_TTL_SECONDS", 60)))),
        timeout=6,
        headers={"Urgency": "high"},
    )


def message_push_targets(connection, message_id: int, channel: str, subscription_id: int | None = None):
    # Re-check privacy and read state both when accepting a job and just before
    # sending it. The queue stores identifiers, never a stale message payload.
    table = "native_push_subscriptions" if channel == "native" else "push_subscriptions"
    return connection.execute(f"""
        SELECT ps.*, users.username, message.body,
               COALESCE(preference.mode, 'all') AS notification_mode,
               COALESCE(settings.quiet_enabled, 0) AS quiet_enabled,
               COALESCE(settings.quiet_start, '22:00') AS quiet_start,
               COALESCE(settings.quiet_end, '08:00') AS quiet_end,
               COALESCE(settings.timezone, 'UTC') AS timezone
        FROM {table} ps
        JOIN users ON users.id = ps.user_id
        JOIN messages message ON message.id = ? AND message.deleted_at IS NULL
        JOIN chat_members membership ON membership.user_id = ps.user_id
          AND membership.chat_id = message.chat_id AND message.id>membership.history_after
          AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
        LEFT JOIN notification_settings settings ON settings.user_id = ps.user_id
        LEFT JOIN chat_notification_settings preference
          ON preference.user_id = ps.user_id AND preference.chat_id = message.chat_id
        WHERE ps.user_id != message.sender_id AND (? IS NULL OR ps.id = ?)
          AND message.id > COALESCE((SELECT last_read_message_id FROM chat_read_state
              WHERE user_id = ps.user_id AND chat_id = message.chat_id), 0)
          AND NOT EXISTS (SELECT 1 FROM user_blocks block WHERE
              (block.blocker_id = ps.user_id AND block.blocked_id = message.sender_id)
              OR (block.blocked_id = ps.user_id AND block.blocker_id = message.sender_id))
        """, (message_id, subscription_id, subscription_id)).fetchall()


def push_target_enabled(subscription) -> bool:
    return (subscription["notification_mode"] != "muted" and not quiet_hours_active(subscription)
            and (subscription["notification_mode"] != "mentions"
                 or mentions_username(str(subscription["body"]), str(subscription["username"]))))


def enqueue_message_push(connection, config, message_id: int) -> None:
    # Called before the message transaction commits. Android enters the queue
    # first so a batch of browser subscriptions cannot delay the phone wakeup.
    for channel, enabled in (("native", fcm_configured(config)), ("web", push_configured(config))):
        if enabled:
            for subscription in message_push_targets(connection, message_id, channel):
                if push_target_enabled(subscription):
                    takt_push_queue.enqueue(connection, message_id, channel, subscription)


def reaction_notification_recipient(connection, message_id, actor_id):
    return connection.execute('''SELECT m.sender_id AS user_id, m.chat_id,
        COALESCE(p.mode, 'all') AS notification_mode,
        COALESCE(s.quiet_enabled, 0) AS quiet_enabled,
        COALESCE(s.quiet_start, '22:00') AS quiet_start,
        COALESCE(s.quiet_end, '08:00') AS quiet_end, COALESCE(s.timezone, 'UTC') AS timezone
        FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=m.sender_id
        JOIN chat_members actor ON actor.chat_id=m.chat_id AND actor.user_id=?
        LEFT JOIN notification_settings s ON s.user_id=m.sender_id
        LEFT JOIN chat_notification_settings p ON p.user_id=m.sender_id AND p.chat_id=m.chat_id
        WHERE m.id=? AND m.deleted_at IS NULL AND m.sender_id!=?
        AND cm.removed_at IS NULL AND cm.trashed_at IS NULL
        AND actor.removed_at IS NULL AND actor.trashed_at IS NULL AND actor.role!='restricted'
        AND m.id>cm.history_after AND m.id>actor.history_after
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
          (b.blocker_id=m.sender_id AND b.blocked_id=?) OR (b.blocked_id=m.sender_id AND b.blocker_id=?))''',
        (actor_id, message_id, actor_id, actor_id, actor_id)).fetchone()


def reaction_recipient_enabled(recipient):
    return bool(recipient and recipient['notification_mode'] == 'all' and not quiet_hours_active(recipient))


def enqueue_reaction_notification(connection, config, message_id, actor_id, emoji):
    recipient = reaction_notification_recipient(connection, message_id, actor_id)
    if not reaction_recipient_enabled(recipient):
        return
    actor = connection.execute('SELECT display_name FROM users WHERE id=?', (actor_id,)).fetchone()
    reaction = connection.execute('SELECT created_at FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?',
        (message_id, actor_id, emoji)).fetchone()
    payload = {'action': 'reaction-notification', 'type': 'reaction', 'message_id': message_id,
               'sender_id': actor_id, 'sender': actor['display_name'], 'emoji': emoji, 'mentioned': False,
               'reaction_created_at': reaction['created_at'],
               'body': f'{emoji} Реакция на ваше сообщение',
               'avatar_url': notification_avatar_url(str(config['SECRET_KEY']), actor_id)}
    cursor = connection.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'chat',?,?)",
        (recipient['user_id'], recipient['chat_id'], event_payload_json(payload), utc_now()))
    event_id = cursor.lastrowid
    for channel, enabled in (('native', fcm_configured(config)), ('web', push_configured(config))):
        if not enabled:
            continue
        table = 'native_push_subscriptions' if channel == 'native' else 'push_subscriptions'
        for subscription in connection.execute(f'SELECT * FROM {table} WHERE user_id=?', (recipient['user_id'],)):
            takt_push_queue.enqueue(connection, message_id, channel, subscription, event_id=event_id)


def queued_reaction(connection, job):
    event = connection.execute("SELECT * FROM realtime_events WHERE id=? AND user_id=? AND kind='chat'",
        (job['event_id'], job['user_id'])).fetchone()
    if not event:
        return None
    payload = json.loads(event['payload'])
    if payload.get('action') != 'reaction-notification' or payload.get('message_id') != job['message_id']:
        return None
    recipient = reaction_notification_recipient(connection, job['message_id'], payload['sender_id'])
    if not reaction_recipient_enabled(recipient) or recipient['user_id'] != job['user_id']:
        return None
    reaction = connection.execute('SELECT created_at FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?',
        (job['message_id'], payload['sender_id'], payload['emoji'])).fetchone()
    if not reaction or reaction['created_at'] != payload.get('reaction_created_at'):
        return None
    return {**payload, 'notification_id': job['event_id'], 'title': payload['sender'],
        'sender_name': payload['sender'], 'user_id': job['user_id'], 'chat_id': event['chat_id'],
        'url': f"/#chat={event['chat_id']}"}


def plain_message_summary(raw_body, attachment=None, attachment_count=1):
    """Human-readable labels for notifications; never rewrite stored bodies/events."""
    body = conceal_message_spoilers(raw_body)
    media = provider_media_from_body(body)
    event_label = system_event_label(body)
    if event_label:
        return event_label
    if media:
        return "Стикер" if media["kind"] == "sticker" else "GIF"
    if attachment:
        name = str(attachment["original_name"] or "")
        if not body or body in (name, name[:240]) or re.fullmatch(r"(?:Медиа|Media) · \d+", body):
            content_type = str(attachment["content_type"] or "")
            return (f"Медиа · {attachment_count}" if attachment_count > 1 else
                    "Фото" if content_type.startswith("image/") else
                    "Видео" if content_type.startswith("video/") else
                    "Голосовое сообщение" if attachment["kind"] == "voice" else
                    "Аудио" if content_type.startswith("audio/") else "Файл")
    if ':takt_' in body:
        body = re.sub(r"```[\s\S]*?```|`[^`]*`|(?:https?://|mailto:)[^\s<>]+|:takt_[a-z]+_[a-z]+:",
                      lambda match: takt_hero_packs.TAKT_FALLBACKS.get(match[0], match[0]), body)
    tokens = re.compile(r":hots_[a-z0-9_-]+:")
    if tokens.search(body):
        body = tokens.sub("Эмодзи", body) if tokens.sub("", body).strip() else "Эмодзи"
    return body or "Новое сообщение"


def deliver_queued_push(config, job):
    channel = job["channel"]
    if time.time() >= job["expires_at"]:
        return takt_push_queue.Outcome("skipped", "expired")
    connection = takt_push_queue.connect(config["DATABASE"])
    try:
        reaction_payload = queued_reaction(connection, job) if job.get('event_id') else None
        if job.get('event_id'):
            if not reaction_payload:
                return takt_push_queue.Outcome('skipped', 'ineligible')
            table = 'native_push_subscriptions' if channel == 'native' else 'push_subscriptions'
            candidates = connection.execute(f'SELECT * FROM {table} WHERE id=?', (job['subscription_id'],)).fetchall()
        else:
            candidates = message_push_targets(connection, job["message_id"], channel, job["subscription_id"])
        subscription = dict(candidates[0]) if candidates else None
        if (not subscription or int(subscription["user_id"]) != job["user_id"]
                or subscription["device_id"] != job["device_id"]
                or takt_push_queue.delivery_key(channel, subscription, job.get('event_id', 0)) != job["subscription_key"]
                or (not reaction_payload and not push_target_enabled(subscription))):
            return takt_push_queue.Outcome("skipped", "ineligible")
        message = connection.execute("""SELECT m.chat_id, m.sender_id, m.body, c.title, c.kind,
            sender.display_name FROM messages m JOIN chats c ON c.id=m.chat_id
            JOIN users sender ON sender.id=m.sender_id WHERE m.id=? AND m.deleted_at IS NULL""",
            (job["message_id"],)).fetchone()
        if not message:
            return takt_push_queue.Outcome("skipped", "deleted")
        raw_body = str(message["body"])
        attachment = connection.execute('''SELECT a.original_name, a.content_type, a.kind,
            (SELECT COUNT(*) FROM message_attachments WHERE message_id=?) AS attachment_count
            FROM message_attachments link JOIN attachments a ON a.id=link.attachment_id
            WHERE link.message_id=? ORDER BY link.position, a.id LIMIT 1''',
            (job["message_id"], job["message_id"])).fetchone()
        body = plain_message_summary(raw_body, attachment, int(attachment["attachment_count"]) if attachment else 0)[:240]
        sender_name = str(message["display_name"])
        title = f"{sender_name} · {message['title']}" if message["kind"] == "group" else sender_name
        payload = {
            "title": title, "body": body, "chat_id": message["chat_id"], "message_id": job["message_id"],
            "sender_id": message["sender_id"], "sender_name": sender_name,
            "chat_kind": message["kind"], "chat_title": message["title"],
            "user_id": job["user_id"], "url": f"/#chat={message['chat_id']}",
            "avatar_url": notification_avatar_url(str(config["SECRET_KEY"]), int(message["sender_id"])),
            "badge_count": unread_count_for_user(connection, job["user_id"]),
        }
        if reaction_payload:
            payload = reaction_payload
    finally:
        # A stalled provider never retains a SQLite read/write transaction.
        connection.close()
    try:
        provider_config = dict(config) | {"PUSH_TTL_SECONDS": max(0, int(job["expires_at"] - time.time()))}
        if channel == "native":
            send_fcm_push(provider_config, subscription["token"], payload)
        else:
            send_web_push(provider_config, subscription, payload)
        outcome = takt_push_queue.Outcome("sent")
    except Exception as error:
        outcome = takt_push_queue.provider_failure(error, channel)
    connection = takt_push_queue.connect(config["DATABASE"])
    try:
        table = "native_push_subscriptions" if channel == "native" else "push_subscriptions"
        identity = "token = ?" if channel == "native" else "endpoint = ? AND p256dh = ? AND auth = ?"
        identity_values = (subscription["token"],) if channel == "native" else (
            subscription["endpoint"], subscription["p256dh"], subscription["auth"])
        # An expired response for an old registration must not revoke a token
        # rotated or rebound to another account while the provider was running.
        where = f"id = ? AND user_id = ? AND device_id = ? AND {identity}"
        values = (job["subscription_id"], job["user_id"], job["device_id"], *identity_values)
        if outcome.status == "sent":
            connection.execute(f"UPDATE {table} SET last_used_at = ? WHERE {where}", (utc_now(), *values))
        elif outcome.reason == "expired":
            connection.execute(f"DELETE FROM {table} WHERE {where}", values)
        if outcome.status != "sent":
            dimension = "expired" if outcome.reason == "expired" else "network" if outcome.reason == "network" else "rejected"
            record_operational_metric(connection, "push_failure", dimension, 1)
        connection.commit()
    finally:
        connection.close()
    return outcome


def deliver_push_for_message(config: dict[str, Any], chat_id: int, message_id: int, sender_id: int) -> None:
    """Drain a message synchronously for administrative checks and isolated tests."""
    connection = takt_push_queue.connect(config["DATABASE"])
    try:
        if not connection.execute("SELECT 1 FROM messages WHERE id=? AND chat_id=? AND sender_id=?",
                                  (message_id, chat_id, sender_id)).fetchone():
            return
        enqueue_message_push(connection, config, message_id)
        connection.commit()
    finally:
        connection.close()
    while jobs := takt_push_queue.claim(config["DATABASE"], message_id=message_id):
        deliveries = {push_delivery_pool.submit(deliver_queued_push, config, job): job for job in jobs}
        for future in as_completed(deliveries):
            takt_push_queue.finish(config["DATABASE"], deliveries[future], future.result())


def deliver_notification_read_sync(config: dict[str, Any], user_id: int, chat_id: int, read_through: int) -> None:
    connection = sqlite3.connect(str(config["DATABASE"]), timeout=15)
    connection.row_factory = sqlite3.Row
    try:
        subscriptions = connection.execute(
            "SELECT token FROM native_push_subscriptions WHERE user_id = ? AND platform = 'android' AND read_sync = 1",
            (user_id,),
        ).fetchall()
        payload = {"type": "read_sync", "user_id": user_id, "chat_id": chat_id,
                   "read_through": read_through}
    finally:
        connection.close()

    expired_tokens: list[str] = []
    failure_dimensions: list[str] = []
    for subscription in subscriptions:
        try:
            send_fcm_push(config, str(subscription["token"]), payload)
        except Exception as error:
            # Reading must succeed even when a device or FCM is unreachable.
            # Active clients reconcile the same watermark from /api/state.
            expired = error.__class__.__name__ in {"UnregisteredError", "NotFoundError"}
            failure_dimensions.append("expired" if expired else "rejected")
            if expired:
                expired_tokens.append(str(subscription["token"]))
    if not expired_tokens and not failure_dimensions:
        return
    connection = sqlite3.connect(str(config["DATABASE"]), timeout=15)
    connection.execute("PRAGMA busy_timeout = 5000")
    try:
        connection.executemany(
            "DELETE FROM native_push_subscriptions WHERE token = ?",
            ((token,) for token in expired_tokens),
        )
        for dimension in failure_dimensions:
            record_operational_metric(connection, "push_failure", dimension, 1)
        connection.commit()
    finally:
        connection.close()


def schedule_notification_read_sync(config: dict[str, Any], user_id: int, chat_id: int, read_through: int) -> None:
    if not fcm_configured(config):
        return
    snapshot = {"DATABASE": str(config["DATABASE"]), "FCM_SERVICE_ACCOUNT_B64": str(config.get("FCM_SERVICE_ACCOUNT_B64") or "")}
    threading.Thread(target=deliver_notification_read_sync, args=(snapshot, user_id, chat_id, read_through),
                     name=f"takt-read-sync-{chat_id}", daemon=True).start()


def start_call_alerts(config, *, wake=False):
    if config.get("TESTING") or not fcm_configured(config):
        return
    snapshot = {key: config.get(key) for key in ("DATABASE", "FCM_SERVICE_ACCOUNT_B64")}
    takt_push_queue.start(str(config["DATABASE"]), lambda job: takt_calls.deliver_alert(
        snapshot, job, send=send_fcm_push, quiet_hours_active=quiet_hours_active), wake=wake, call_alerts=True)


def start_push_queue(config, *, wake=False):
    if config.get("TESTING") or (not push_configured(config) and not fcm_configured(config)):
        return False
    snapshot = {key: config.get(key) for key in (
        "DATABASE", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT",
        "FCM_SERVICE_ACCOUNT_B64", "SECRET_KEY",
    )}
    takt_push_queue.start(str(config["DATABASE"]), lambda job: deliver_queued_push(snapshot, job), wake=wake)
    return True


def schedule_push_for_message(config: dict[str, Any], chat_id: int, message_id: int, sender_id: int) -> bool:
    # Work is already durable in the message transaction. This is only a prompt
    # wakeup; the poller recovers it even if the process dies before this call.
    return start_push_queue(config, wake=True)


def ensure_test_companion(connection: sqlite3.Connection, user_id: int) -> int:
    companion = connection.execute(
        "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
    ).fetchone()
    if not companion:
        now = utc_now()
        connection.execute(
            """
            INSERT OR IGNORE INTO users
                (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
            VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
            """,
            (TEST_COMPANION_USERNAME, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now),
        )
        companion = connection.execute(
            "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
        ).fetchone()
        if not companion:
            connection.execute(
                """
                INSERT INTO users
                    (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
                VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
                """,
                (f"{TEST_COMPANION_USERNAME}_{uuid.uuid4().hex[:6]}", TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now),
            )
            companion = connection.execute(
                "SELECT id FROM users WHERE platform_user_id = ?", (TEST_COMPANION_PLATFORM_ID,)
            ).fetchone()
    companion_id = int(companion["id"])
    existing = connection.execute(
        """
        SELECT c.id FROM chats c
        JOIN chat_members viewer ON viewer.chat_id = c.id AND viewer.user_id = ? AND viewer.removed_at IS NULL
        JOIN chat_members bot ON bot.chat_id = c.id AND bot.user_id = ? AND bot.removed_at IS NULL
        WHERE c.kind = 'direct'
          AND (SELECT COUNT(*) FROM chat_members WHERE chat_id = c.id AND removed_at IS NULL) = 2
        LIMIT 1
        """,
        (user_id, companion_id),
    ).fetchone()
    if existing:
        return int(existing["id"])

    now = utc_now()
    chat_cursor = connection.execute(
        "INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES ('Личный диалог', 'direct', 'М', 'mint', ?)",
        (now,),
    )
    chat_id = int(chat_cursor.lastrowid)
    connection.executemany(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
        [(chat_id, user_id, "member", now), (chat_id, companion_id, "member", now)],
    )
    greeting = connection.execute(
        "INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (?, ?, ?, 'text', ?)",
        (chat_id, companion_id, TEST_COMPANION_GREETING, now),
    )
    connection.execute(
        "INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, 'reply', 'active', ?)",
        (user_id, chat_id, int(greeting.lastrowid), now),
    )
    return chat_id


def respond_as_test_companion(
    connection: sqlite3.Connection, chat_id: int, sender_id: int, message_id: int, body: str
) -> int | None:
    companion = connection.execute(
        """
        SELECT u.id FROM users u JOIN chat_members cm ON cm.user_id = u.id
        WHERE cm.chat_id = ? AND u.platform_user_id = ? LIMIT 1
        """,
        (chat_id, TEST_COMPANION_PLATFORM_ID),
    ).fetchone()
    if not companion or int(companion["id"]) == sender_id:
        return None
    read_at = utc_now()
    connection.execute("UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = ? WHERE id = ?", (read_at, read_at, message_id))
    reply_body = (
        "Прочитала вопрос. Сообщение дошло — отвечаю сразу, чтобы проверить диалог."
        if "?" in body
        else "Прочитала. Сообщение дошло — отвечаю сразу, чтобы проверить диалог."
    )
    reply = connection.execute(
        "INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)",
        (chat_id, int(companion["id"]), reply_body, message_id, read_at),
    )
    notify_chat_members(connection, chat_id, int(reply.lastrowid), int(companion["id"]), read_at)
    return int(reply.lastrowid)


@lru_cache(maxsize=32)
def compressed_static_bytes(content: bytes) -> bytes:
    return gzip.compress(content, compresslevel=5, mtime=0)


class TaktSessionInterface(SecureCookieSessionInterface):
    def should_set_cookie(self, app: Flask, session) -> bool:
        # A late shell, asset or API response must neither reissue an old
        # session nor change the Vary: Cookie key of private cached previews.
        # Keep explicit changes and the verified renewal in /api/session.
        if not session.modified and not getattr(g, "renew_session_cookie", False):
            return False
        return super().should_set_cookie(app, session)


def create_app(test_config: dict[str, object] | None = None) -> Flask:
    production_mode = env_flag("TAKT_PRODUCTION")
    bind_host = os.getenv("TAKT_HOST", "127.0.0.1")
    app = Flask(__name__, instance_relative_config=True)
    app.session_interface = TaktSessionInterface()
    @app.get('/api/packs/hots/<filename>')
    def bundled_hero_stickers(filename):
        # A fixed public asset also lets an older native bundle display new stickers.
        if filename not in takt_hero_packs.PACK_FILES:
            return Response(status=404)
        return compressed_static(f'packs/hots/{filename}')

    app.extensions['event_wakeups'] = EventWakeups()
    app.extensions['realtime_worker'] = RealtimeWorker.detect()
    app.extensions['breach_start_lock'] = threading.Lock()
    app.extensions['feed_poller_start_lock'] = threading.Lock()
    original_static = app.view_functions['static']
    client_source, script_bundles = client_assets(Path(app.root_path))

    @lru_cache(maxsize=1)
    def messenger_template():
        return app.jinja_env.from_string(client_source)

    def compressed_static(filename: str) -> Response:
        # The shared manifest resolves its SVG beside the manifest on both hosts.
        if filename == 'favicon.svg':
            filename = 'icons/favicon.svg'
        if filename in script_bundles:
            content, digest = script_bundles[filename]
            if request.args.get('v', digest) != digest:
                # Never store a new chunk under an older page's immutable URL.
                return Response(status=404, headers={'Cache-Control': 'no-store'})
            response = send_file(BytesIO(content), mimetype='text/javascript', etag=digest, conditional=True)
        else:
            response = original_static(filename=filename)
        bundled_svg = filename in takt_hero_packs.BUNDLED_SVG_PATHS
        if bundled_svg:
            response.mimetype = 'image/svg+xml'
            response.cache_control.max_age = 31536000
            response.cache_control.immutable = True
        if Path(filename).suffix not in {'.js', '.css'} and not bundled_svg:
            return response
        response.vary.add('Accept-Encoding')
        if (request.method == 'GET' and response.status_code == 200 and 'Range' not in request.headers
                and request.accept_encodings['gzip'] > 0 and not response.headers.get('Content-Encoding')
                and 512 <= (response.content_length or 0) <= 4 * 1024 * 1024):
            response.direct_passthrough = False
            raw = response.get_data()
            compressed = compressed_static_bytes(raw)
            if len(compressed) < len(raw):
                response.set_data(compressed)
                response.headers['Content-Encoding'] = 'gzip'
                response.headers.pop('Accept-Ranges', None)
                etag, _ = response.get_etag()
                if etag:
                    response.set_etag(etag, weak=True)
        return response

    app.view_functions['static'] = compressed_static
    app.config.from_mapping(
        TESTING=False,
        DATABASE=os.getenv("TAKT_DATABASE", str(Path(app.instance_path) / "takt.sqlite3")),
        UPLOAD_FOLDER=os.getenv("TAKT_UPLOAD_FOLDER", str(Path(app.instance_path) / "uploads")),
        BACKUP_FOLDER=os.getenv("TAKT_BACKUP_FOLDER", str(Path(app.instance_path) / "backups")),
        PRIVATE_DOWNLOAD_FOLDER=os.getenv("TAKT_PRIVATE_DOWNLOAD_FOLDER", str(Path(app.instance_path) / "downloads")),
        PRIVATE_DOWNLOAD_TOKEN_HASH=os.getenv("TAKT_PRIVATE_DOWNLOAD_TOKEN_HASH", "").strip().lower(),
        GIPHY_API_KEY=os.getenv("GIPHY_API_KEY", ""),
        TAKT_AI_SERVICE_URL=os.getenv("TAKT_AI_SERVICE_URL", ""),
        TAKT_AI_SERVICE_TOKEN=os.getenv("TAKT_AI_SERVICE_TOKEN", ""),
        TAKT_AI_SERVICE_ALLOWED_HOSTS=os.getenv("TAKT_AI_SERVICE_ALLOWED_HOSTS", ""),
        VAPID_PUBLIC_KEY=os.getenv("TAKT_VAPID_PUBLIC_KEY", "").strip(),
        VAPID_PRIVATE_KEY=os.getenv("TAKT_VAPID_PRIVATE_KEY", "").strip(),
        VAPID_SUBJECT=os.getenv("TAKT_VAPID_SUBJECT", "mailto:notifications@aestryon.com").strip(),
        FCM_SERVICE_ACCOUNT_B64=os.getenv("TAKT_FCM_SERVICE_ACCOUNT_B64", "").strip(),
        SECRET_KEY=os.getenv("TAKT_SECRET_KEY", DEFAULT_SECRET_KEY),
        SERVICE_MODERATOR_IDS=os.getenv("TAKT_SERVICE_MODERATOR_IDS", ""),
        ADMIN_IDS=os.getenv("TAKT_ADMIN_IDS", ""),
        STUN_URLS=os.getenv("TAKT_STUN_URLS", takt_calls.DEFAULT_STUN),
        TURN_URLS=os.getenv("TAKT_TURN_URLS", ""),
        TURN_SECRET=os.getenv("TAKT_TURN_SECRET", ""),
        ADMIN_COUNTRIES=os.getenv("TAKT_ADMIN_COUNTRIES", ""),
        BREACH_CHECK=env_flag("TAKT_BREACH_CHECK", production_mode),
        AUTH_ORIGIN=os.getenv("TAKT_AUTH_ORIGIN", "").rstrip("/"),
        GOOGLE_CLIENT_ID=os.getenv("TAKT_GOOGLE_CLIENT_ID", ""),
        GOOGLE_CLIENT_SECRET=os.getenv("TAKT_GOOGLE_CLIENT_SECRET", ""),
        DEMO_MODE=env_flag("TAKT_DEMO_MODE", not production_mode),
        MAX_CONTENT_LENGTH=UPLOAD_REQUEST_MAX_BYTES,
        ATTACHMENT_MAX_BYTES=ATTACHMENT_MAX_BYTES,
        VIDEO_MAX_BYTES=VIDEO_MAX_BYTES,
        SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=env_flag("TAKT_COOKIE_SECURE", production_mode),
        PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 30,
        RATE_LIMIT_MUTATIONS=180,
        RATE_LIMIT_MUTATION_WINDOW=60,
        # An album is up to 8 uploads and a flaky mobile link retries them, so the
        # previous 20/600s budget was exhausted by two albums and then 429'd the rest.
        RATE_LIMIT_UPLOADS=60,
        RATE_LIMIT_UPLOAD_WINDOW=600,
        RATE_LIMIT_INVITES=20,
        RATE_LIMIT_INVITE_WINDOW=3600,
        ALERT_WEBHOOK_URL=os.getenv("TAKT_ALERT_WEBHOOK_URL", ""),
        ALERT_WEBHOOK_TOKEN=os.getenv("TAKT_ALERT_WEBHOOK_TOKEN", ""),
        ALERT_THROTTLE_SECONDS=ALERT_THROTTLE_SECONDS,
        PRODUCTION_MODE=production_mode,
        BIND_HOST=bind_host,
        TRUSTED_PROXY_CIDRS=os.getenv("TAKT_TRUSTED_PROXY_CIDRS", ""),
        FEEDS_ENABLED=env_flag("TAKT_FEEDS_ENABLED", True),
        FEEDS_POLLING_ENABLED=env_flag("TAKT_FEEDS_POLLING_ENABLED", True),
    )
    if test_config:
        app.config.update(test_config)
    if app.config["TESTING"] and (not test_config or "FEEDS_POLLING_ENABLED" not in test_config):
        app.config["FEEDS_POLLING_ENABLED"] = False
    exposed_host = str(app.config["BIND_HOST"]).strip().lower() not in {"127.0.0.1", "localhost", "::1"}
    # Local development can still run one-off checks without storing a monitor token.
    app.config["BREACH_MONITOR"] = bool(app.secret_key and app.secret_key != DEFAULT_SECRET_KEY)
    if (app.config["PRODUCTION_MODE"] or exposed_host) and app.config["SECRET_KEY"] == DEFAULT_SECRET_KEY:
        raise RuntimeError("TAKT_SECRET_KEY must be set for production or a non-loopback TAKT_HOST")
    app.teardown_appcontext(close_db)
    init_database(app)
    takt_breach.init_monitor(app)

    def enforce_request_limit(scope: str, subject: str, limit: int, window_seconds: int) -> tuple[Response, int] | None:
        allowed, remaining, retry_after = consume_rate_limit(
            get_db(), scope, subject, max(1, int(limit)), max(1, int(window_seconds))
        )
        return None if allowed else rate_limit_response(limit, remaining, retry_after)

    takt_admin.register(app, get_db=get_db, login_required=login_required, csrf_required=csrf_required,
                        current_user_id=current_user_id, session_credentials_revoked=session_credentials_revoked,
                        utc_now=utc_now, normalize_username=normalize_username)
    takt_account.register_routes(
        app, get_db=get_db, login_required=login_required, csrf_required=csrf_required,
        reactivate=reactivate_next_session_inbox, current_user_id=current_user_id, establish_session=establish_session,
        request_device_id=request_device_id, utc_now=utc_now, enforce_request_limit=enforce_request_limit,
        client_network_address=client_network_address, normalize_username=normalize_username,
        is_service_moderator=is_service_moderator, emit_chat_event=emit_chat_event,
        unlink_if_available=unlink_if_available, session_credentials_revoked=session_credentials_revoked,
    )

    @app.before_request
    def assign_request_id() -> None:
        g.request_id = normalize_request_id(request.headers.get("X-Request-ID"))

    def charge_realtime_limits(items):
        connection = get_db()
        try:
            decisions = [consume_rate_limit(connection, *params, commit=False) for params in items]
            connection.commit()
            return decisions
        except BaseException:
            connection.rollback()
            raise

    @app.before_request
    def limit_authenticated_mutations() -> tuple[Response, int] | None:
        if request.method in {"GET", "HEAD", "OPTIONS"} or not request.path.startswith("/api/"):
            return None
        if request.path.startswith("/api/auth/"):
            return None
        user_id = current_user_id()
        if user_id is None:
            return None
        scope = "mutation"
        limit = int(app.config["RATE_LIMIT_MUTATIONS"])
        window = int(app.config["RATE_LIMIT_MUTATION_WINDOW"])
        if re.fullmatch(r"/api/chats/\d+/attachments", request.path) or request.path == "/api/profile/avatar":
            scope, limit, window = "upload", int(app.config["RATE_LIMIT_UPLOADS"]), int(app.config["RATE_LIMIT_UPLOAD_WINDOW"])
        elif request.path == "/api/delivery":
            scope, limit, window = "delivery", 600, 60
        elif request.path == "/api/metrics":
            scope, limit, window = "metrics", 30, 60
        elif re.fullmatch(r"/api/chats/\d+/invites", request.path):
            scope, limit, window = "invite", int(app.config["RATE_LIMIT_INVITES"]), int(app.config["RATE_LIMIT_INVITE_WINDOW"])
        elif request.path == "/api/support" or re.fullmatch(r"/api/messages/\d+/reports", request.path):
            scope, limit, window = "report", 12, 3600
        worker = app.extensions['realtime_worker']
        if worker and worker.local() and request.endpoint in {'api_send_message', 'api_delivery'}:
            item = (scope, f"user:{user_id}", max(1, limit), max(1, window), int(time.time()))
            allowed, remaining, retry_after = worker.batch('quota', item, charge_realtime_limits)
            return None if allowed else rate_limit_response(limit, remaining, retry_after)
        return enforce_request_limit(scope, f"user:{user_id}", limit, window)

    @app.after_request
    def secure_response(response: Response) -> Response:
        request_id = str(getattr(g, "request_id", normalize_request_id(None)))
        response.headers["X-Request-ID"] = request_id
        if request.path.startswith("/api/") and response.status_code >= 400 and response.is_json:
            payload = response.get_json(silent=True)
            if isinstance(payload, dict) and payload.get("error"):
                payload.setdefault("code", ERROR_CODE_BY_STATUS.get(response.status_code, "REQUEST_FAILED"))
                payload.setdefault("request_id", request_id)
                response.set_data(app.json.dumps(payload) + "\n")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if request.path.startswith("/static/") and response.status_code in {200, 206, 304}:
            response.headers["Cache-Control"] = (
                "public, max-age=31536000, immutable"
                if request.args.get("v") or response.cache_control.immutable
                else "public, max-age=86400"
            )
        if app.config["PRODUCTION_MODE"]:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        return response

    @app.errorhandler(HTTPException)
    def structured_http_error(error: HTTPException) -> tuple[Response, int] | HTTPException:
        if not request.path.startswith("/api/"):
            return error
        status = int(error.code or 500)
        message = {
            404: "Маршрут не найден",
            405: "Метод не поддерживается",
        }.get(status, "Не удалось выполнить запрос")
        return jsonify({"error": message, "code": ERROR_CODE_BY_STATUS.get(status, "REQUEST_FAILED")}), status

    @app.errorhandler(Exception)
    def unexpected_server_error(error: Exception) -> tuple[Response, int]:
        if isinstance(error, sqlite3.IntegrityError) and str(error) in {"KEY_PACKAGE_QUOTA", "PUSH_SUBSCRIPTION_LIMIT", "STORAGE_QUOTA"}:
            get_db().rollback()
            return jsonify({"error": "Достигнут лимит хранения", "code": str(error)}), 409
        request_id = str(getattr(g, "request_id", normalize_request_id(None)))
        route = request.url_rule.rule if request.url_rule else "/api/<unmatched>"
        event = safe_server_event(error, request_id, route, request.method)
        app.logger.error("takt_server_event=%s", json.dumps(event, ensure_ascii=False, separators=(",", ":")))
        schedule_server_alert(app.config, event)
        return jsonify({
            "error": "Не удалось выполнить запрос. Повторите попытку чуть позже",
            "code": "INTERNAL_ERROR",
            "request_id": request_id,
        }), 500

    @app.get("/")
    @app.get("/messenger")
    def messenger() -> Response:
        shell_attribute = ' data-app-shell="native"' if request.args.get("source") == "native" else ""
        page = render_template(messenger_template()).replace("__RELEASE_VERSION__", APP_RELEASE)
        response = make_response(page.replace("__APP_SHELL_ATTRIBUTE__", shell_attribute))
        response.headers["Cache-Control"] = "no-store"
        if request.args.get("source") == "offline-shell" and "Cookie" not in request.headers and "Authorization" not in request.headers:
            # Explicit opt-in for the account-neutral template fetched without
            # credentials. Never cache a normal navigation or authenticated API.
            response.headers["X-Takt-Offline-Shell"] = APP_RELEASE
            response.headers["Cache-Control"] = "public, no-cache"
        response.headers["Permissions-Policy"] = "geolocation=(), camera=(self), microphone=(self), payment=(), usb=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
            "form-action 'self'; script-src 'self'; style-src 'self'; font-src 'self'; frame-src https://www.youtube.com; "
            "img-src 'self' data: blob: https://giphy.com https://*.giphy.com; "
            "media-src 'self' blob: https:; "
            "connect-src 'self' https://api.giphy.com https://pingback.giphy.com https://*.giphy.com"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        # YouTube requires the embedding page's origin as its client identity.
        # This policy sends the origin, never the chat path or query string.
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response

    @app.get("/internal/ready")
    def deployment_readiness() -> tuple[Response, int] | Response:
        """Check the storage needed for messages, independently of the HTML shell."""
        try:
            database = Path(str(app.config["DATABASE"])).resolve()
            uploads = Path(str(app.config["UPLOAD_FOLDER"])).resolve()
            with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True, timeout=2)) as connection:
                tables = {row[0] for row in connection.execute(
                    "SELECT name FROM sqlite_schema WHERE type = 'table' "
                    "AND name IN ('messages', 'realtime_events', 'attachments')"
                )}
                if tables != {'messages', 'realtime_events', 'attachments'}:
                    raise sqlite3.DatabaseError("messaging schema unavailable")
            if shutil.disk_usage(uploads).free < 128 * 1024 * 1024:
                raise OSError("insufficient upload space")
            with tempfile.TemporaryFile(dir=uploads) as probe:
                probe.write(b"ready")
                probe.flush()
        except (OSError, sqlite3.Error):
            response = jsonify({"ready": False})
            response.status_code = 503
        else:
            response = jsonify({"ready": True})
        response.headers["Cache-Control"] = "no-store"
        return response

    register_download_routes(
        app, release=APP_RELEASE, origin=PRODUCTION_APP_ORIGIN,
        login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        enforce_request_limit=enforce_request_limit, client_network_address=client_network_address,
    )

    @app.get("/api/version")
    def api_version() -> Response:
        response = jsonify({"release": APP_RELEASE})
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/embed/youtube/<video_id>")
    def native_youtube_embed(video_id: str) -> Response:
        if not YOUTUBE_VIDEO_ID_PATTERN.fullmatch(video_id):
            return make_response("", 404)
        raw_start = request.args.get("start", "")
        start = int(raw_start) if raw_start.isascii() and raw_start.isdigit() and len(raw_start) <= 10 and 0 < int(raw_start) <= 2147483647 else None
        parameters = {
            "playsinline": "1",
            "autoplay": "1",
            "controls": "1",
            "fs": "1",
            "origin": NATIVE_YOUTUBE_ORIGIN,
            "widget_referrer": NATIVE_APP_IDENTITY,
        }
        if start is not None:
            parameters["start"] = str(start)
        player_url = f"https://www.youtube.com/embed/{video_id}?{urlencode(parameters)}"
        page = (
            "<!doctype html><html><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">"
            "<meta name=\"referrer\" content=\"strict-origin-when-cross-origin\">"
            "<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;background:#000;overflow:hidden}"
            "iframe{display:block}</style></head><body>"
            f"<iframe title=\"YouTube video player\" src=\"{player_url}\" "
            "referrerpolicy=\"strict-origin-when-cross-origin\" "
            "allow=\"autoplay; encrypted-media; fullscreen; picture-in-picture\" allowfullscreen></iframe>"
            "</body></html>"
        )
        response = make_response(page)
        response.headers["Content-Type"] = "text/html; charset=utf-8"
        response.headers["Cache-Control"] = "public, max-age=3600"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube.com; "
            "frame-ancestors http://tauri.localhost https://tauri.localhost tauri:; base-uri 'none'; form-action 'none'"
        )
        response.headers["Permissions-Policy"] = "autoplay=(self \"https://www.youtube.com\"), fullscreen=(self \"https://www.youtube.com\")"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/link-preview/youtube/<video_id>")
    @login_required
    def api_youtube_link_preview(video_id: str) -> Response | tuple[Response, int]:
        if not YOUTUBE_VIDEO_ID_PATTERN.fullmatch(video_id):
            return make_response("", 404)
        upstream_request = UrlRequest(
            f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
            headers={"User-Agent": "Takt-Link-Preview/1.0", "Accept": "image/jpeg,image/webp"},
        )
        try:
            with urlopen(upstream_request, timeout=4) as upstream:
                content_type = str(upstream.headers.get("Content-Type", "")).split(";", 1)[0].lower()
                content = upstream.read(LINK_PREVIEW_MAX_BYTES + 1)
        except (HTTPError, URLError, OSError, TimeoutError):
            return make_response("", 502)
        if content_type not in {"image/jpeg", "image/webp"} or len(content) > LINK_PREVIEW_MAX_BYTES:
            return make_response("", 502)
        response = make_response(content)
        response.headers["Content-Type"] = content_type
        response.headers["Cache-Control"] = "private, max-age=86400"
        return response

    @app.get("/api/link-preview/youtube/<video_id>/metadata")
    @login_required
    def api_youtube_link_preview_metadata(video_id: str) -> Response | tuple[Response, int]:
        if not YOUTUBE_VIDEO_ID_PATTERN.fullmatch(video_id):
            return jsonify({"error": "Видео не найдено"}), 404
        video_url = f"https://www.youtube.com/watch?v={video_id}"
        upstream_request = UrlRequest(
            f"https://www.youtube.com/oembed?{urlencode({'url': video_url, 'format': 'json'})}",
            headers={"User-Agent": "Takt-Link-Preview/1.0", "Accept": "application/json"},
        )
        try:
            with urlopen(upstream_request, timeout=4) as upstream:
                content = upstream.read(LINK_PREVIEW_METADATA_MAX_BYTES + 1)
        except (HTTPError, URLError, OSError, TimeoutError):
            return jsonify({"error": "Не удалось получить название видео"}), 502
        if len(content) > LINK_PREVIEW_METADATA_MAX_BYTES:
            return jsonify({"error": "Ответ YouTube слишком большой"}), 502
        try:
            payload = json.loads(content.decode("utf-8"))
            title = " ".join(str(payload.get("title", "")).split())[:300]
        except (UnicodeDecodeError, json.JSONDecodeError, AttributeError):
            title = ""
        if not title:
            return jsonify({"error": "Название видео недоступно"}), 502
        response = jsonify({"title": title})
        response.headers["Cache-Control"] = "private, max-age=86400"
        return response

    takt_spotify.install(app, login_required)
    takt_aestryon.install(app)

    @app.post("/api/cache/clear")
    @login_required
    @csrf_required
    def api_clear_cache() -> Response:
        response = jsonify({"ok": True})
        response.headers["Clear-Site-Data"] = '"cache"'
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/service-worker.js")
    def service_worker() -> Response:
        response = make_response(current_app.send_static_file("js/service-worker.js"))
        response.headers["Content-Type"] = "application/javascript; charset=utf-8"
        response.headers["Cache-Control"] = "no-cache"
        response.headers["Service-Worker-Allowed"] = "/"
        return response

    @app.get("/assets/icons/app-icon-192.png")
    def service_worker_notification_icon() -> Response:
        response = make_response(current_app.send_static_file("icons/app-icon-192.png"))
        response.headers["Cache-Control"] = "public, max-age=86400"
        return response

    @app.get("/api/session")
    def api_session() -> Response:
        user_id = current_user_id()
        if user_id is None:
            return jsonify({"authenticated": False, "hosted_auth": False, **takt_identity.features(), "demo_available": bool(app.config["DEMO_MODE"])})
        connection = get_db()
        user = connection.execute("SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?", (user_id,)).fetchone()
        if not user:
            session.clear()
            return jsonify({"authenticated": False, "hosted_auth": False, **takt_identity.features(), "demo_available": bool(app.config["DEMO_MODE"])})
        device = touch_app_session(connection, user_id)
        if device and device["revoked"]:
            return jsonify({"authenticated": False, "hosted_auth": False, **takt_identity.features(), "demo_available": bool(app.config["DEMO_MODE"]), "session_revoked": True})
        reactivate_next_session_inbox(connection, user_id)
        connection.execute("UPDATE users SET last_seen = ? WHERE id = ?", (utc_now(), user_id))
        connection.commit()
        g.renew_session_cookie = True
        return jsonify({"authenticated": True, "hosted_auth": False, **takt_identity.features(), "demo_available": bool(app.config["DEMO_MODE"]), "csrf_token": session.get("csrf_token"), "user": serialize_user(user), "session_id": device["id"] if device else None})

    @app.patch("/api/profile")
    @login_required
    @csrf_required
    def api_update_profile() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        display_name = re.sub(r"\s+", " ", str(payload.get("display_name", "")).strip())
        bio = str(payload.get("bio", "")).strip()
        if len(display_name) < 2 or len(display_name) > 60:
            return jsonify({"error": "Имя должно содержать от 2 до 60 символов"}), 400
        if len(bio) > 160:
            return jsonify({"error": "Описание длиннее 160 символов"}), 400
        current = connection.execute("SELECT avatar FROM users WHERE id = ?", (user_id,)).fetchone()
        avatar = str(current["avatar"] or "")
        if not avatar.startswith(f"/api/users/{user_id}/avatar"):
            avatar = avatar_for(display_name)
        connection.execute(
            "UPDATE users SET display_name = ?, bio = ?, avatar = ? WHERE id = ?",
            (display_name, bio, avatar, user_id),
        )
        connection.commit()
        user = connection.execute("SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?", (user_id,)).fetchone()
        return jsonify({"user": serialize_user(user)})

    @app.put("/api/profile/avatar")
    @login_required
    @csrf_required
    def api_update_profile_avatar() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        uploaded = request.files.get("file")
        if not uploaded or not uploaded.filename:
            return jsonify({"error": "Выберите изображение"}), 400
        content_type = str(uploaded.mimetype or "").lower()
        file_rule = PROFILE_AVATAR_TYPES.get(content_type)
        if not file_rule:
            return jsonify({"error": "Подойдут JPG, PNG, WebP или GIF"}), 415
        data = uploaded.read(PROFILE_AVATAR_MAX_BYTES + 1)
        if len(data) > PROFILE_AVATAR_MAX_BYTES:
            return jsonify({"error": "Изображение больше 4 МБ"}), 413
        dimensions = validate_profile_avatar(data, content_type)
        if dimensions is None:
            return jsonify({"error": "Файл повреждён или не соответствует выбранному формату"}), 415
        try:
            crop = parse_profile_avatar_crop(request.form, dimensions)
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        if crop is not None:
            if content_type != "image/gif":
                return jsonify({"error": "Параметры кадрирования допустимы только для GIF"}), 400
            cropped = crop_animated_profile_avatar(data, crop)
            if cropped is None or validate_profile_avatar(cropped, content_type) is None:
                return jsonify({"error": "Не удалось сохранить кадрированную GIF-анимацию"}), 422
            data = cropped
        avatar_dir = Path(str(current_app.config["UPLOAD_FOLDER"])) / "profile-avatars"
        avatar_dir.mkdir(parents=True, exist_ok=True)
        storage_key = f"{user_id}-{uuid.uuid4().hex}{file_rule[0]}"
        target = avatar_dir / storage_key
        target.write_bytes(data)
        previous = connection.execute("SELECT storage_key FROM profile_avatars WHERE user_id = ?", (user_id,)).fetchone()
        now = utc_now()
        connection.execute(
            """
            INSERT INTO profile_avatars (user_id, storage_key, content_type, size, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET storage_key = excluded.storage_key,
              content_type = excluded.content_type, size = excluded.size, updated_at = excluded.updated_at
            """,
            (user_id, storage_key, content_type, len(data), now),
        )
        connection.execute("UPDATE users SET avatar = ? WHERE id = ?", (f"/api/users/{user_id}/avatar?v={uuid.uuid4().hex}", user_id))
        connection.execute(
            "INSERT INTO profile_avatar_events (user_id, action, content_type, size, created_at) VALUES (?, 'uploaded', ?, ?, ?)",
            (user_id, content_type, len(data), now),
        )
        connection.commit()
        if previous and previous["storage_key"] != storage_key:
            unlink_if_available(avatar_dir / str(previous["storage_key"]))
        user = connection.execute("SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?", (user_id,)).fetchone()
        return jsonify({"user": serialize_user(user)})

    @app.delete("/api/profile/avatar")
    @login_required
    @csrf_required
    def api_delete_profile_avatar() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        previous = connection.execute("SELECT storage_key FROM profile_avatars WHERE user_id = ?", (user_id,)).fetchone()
        user = connection.execute("SELECT display_name FROM users WHERE id = ?", (user_id,)).fetchone()
        connection.execute("DELETE FROM profile_avatars WHERE user_id = ?", (user_id,))
        connection.execute("UPDATE users SET avatar = ? WHERE id = ?", (avatar_for(str(user["display_name"])), user_id))
        connection.execute(
            "INSERT INTO profile_avatar_events (user_id, action, content_type, size, created_at) VALUES (?, 'deleted', NULL, NULL, ?)",
            (user_id, utc_now()),
        )
        connection.commit()
        if previous:
            unlink_if_available(Path(str(current_app.config["UPLOAD_FOLDER"])) / "profile-avatars" / str(previous["storage_key"]))
        updated = connection.execute("SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?", (user_id,)).fetchone()
        return jsonify({"user": serialize_user(updated)})

    @app.get("/api/users/<int:profile_user_id>/avatar")
    @login_required
    def api_profile_avatar(profile_user_id: int) -> Response | tuple[Response, int]:
        row = get_db().execute(
            "SELECT storage_key, content_type FROM profile_avatars WHERE user_id = ?", (profile_user_id,),
        ).fetchone()
        if not row:
            return jsonify({"error": "Аватар не найден"}), 404
        path = Path(str(current_app.config["UPLOAD_FOLDER"])) / "profile-avatars" / str(row["storage_key"])
        if not path.is_file():
            return jsonify({"error": "Аватар недоступен"}), 404
        response = make_response(send_file(path, mimetype=str(row["content_type"]), conditional=True))
        response.headers["Cache-Control"] = "private, max-age=86400, stale-while-revalidate=300"
        return response

    @app.get("/api/dispute-analysis/config")
    @login_required
    def api_dispute_analysis_config() -> Response | tuple[Response, int]:
        limited = enforce_request_limit("dispute-config", str(current_user_id()), 20, 60)
        if limited:
            return limited
        available = False
        if takt_dispute.service_url(app.config):
            try:
                available = takt_dispute.relay_request(app.config, "/status")
            except takt_dispute.AnalysisError:
                pass
        response = jsonify({"available": available, "provider": "OpenAI", "max_quotes": 40, "privacy_notice": takt_dispute.PRIVACY_NOTICE})
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.post("/api/dispute-analysis")
    @login_required
    @csrf_required
    def api_dispute_analysis() -> Response | tuple[Response, int]:
        try:
            if request.mimetype != "application/json":
                raise takt_dispute.AnalysisError("AI_BAD_PACKET")
            if (request.content_length or 0) > takt_dispute.MAX_PACKET_BYTES:
                raise takt_dispute.AnalysisError("AI_PAYLOAD_TOO_LARGE", 413)
            raw = request.stream.read(takt_dispute.MAX_PACKET_BYTES + 1)
            if len(raw) > takt_dispute.MAX_PACKET_BYTES:
                raise takt_dispute.AnalysisError("AI_PAYLOAD_TOO_LARGE", 413)
            try:
                packet = json.loads(raw)
            except (ValueError, UnicodeError, RecursionError):
                raise takt_dispute.AnalysisError("AI_BAD_PACKET") from None
            takt_dispute.validate_packet(packet)
            if not takt_dispute.service_url(app.config):
                raise takt_dispute.AnalysisError("AI_UNAVAILABLE", 503)
            for scope, limit, window in (("dispute-minute", 3, 60), ("dispute-hour", 12, 3600)):
                limited = enforce_request_limit(scope, str(current_user_id()), limit, window)
                if limited:
                    return limited
            # Only this minimal packet leaves the authenticated app. No user/chat IDs,
            # cookies, session tokens, attachment names or neighboring messages.
            response = jsonify(takt_dispute.relay_request(app.config, "/analyze", packet))
            response.headers["Cache-Control"] = "no-store"
            return response
        except takt_dispute.AnalysisError as error:
            response = jsonify({"code": error.code, "error": takt_dispute.ERROR_MESSAGES[error.code]})
            response.headers["Cache-Control"] = "no-store"
            return response, error.status

    @app.get("/api/media/config")
    @login_required
    def api_media_config() -> Response:
        api_key = str(current_app.config.get("GIPHY_API_KEY", "")).strip()
        return jsonify({"provider": "giphy", "enabled": bool(api_key), "rating": "g", "limit": 18})

    @app.get("/api/media/giphy")
    @login_required
    def api_media_giphy() -> Response | tuple[Response, int]:
        api_key = str(current_app.config.get("GIPHY_API_KEY", "")).strip()
        if not api_key:
            return jsonify({"error": "Каталог GIPHY пока не подключён"}), 503
        kind = str(request.args.get("kind") or "gif").strip().lower()
        if kind not in {"gif", "sticker"}:
            return jsonify({"error": "Неизвестный раздел каталога"}), 400
        query = str(request.args.get("q") or "").strip()[:50]
        language = "ru" if str(request.args.get("lang") or "").lower().startswith("ru") else "en"
        endpoint = "search" if query else "trending"
        parameters = {"api_key": api_key, "limit": 18, "rating": "g"}
        if query:
            parameters.update({"q": query, "lang": language})
        catalog = "stickers" if kind == "sticker" else "gifs"
        upstream = f"https://api.giphy.com/v1/{catalog}/{endpoint}?{urlencode(parameters)}"
        try:
            upstream_request = UrlRequest(upstream, headers={"Accept": "application/json", "User-Agent": "Takt/1"})
            with urlopen(upstream_request, timeout=8) as upstream_response:
                raw = upstream_response.read(3 * 1024 * 1024 + 1)
            if len(raw) > 3 * 1024 * 1024:
                raise ValueError("GIPHY response is too large")
            data = json.loads(raw)
            items = data.get("data") if isinstance(data, dict) else None
            if not isinstance(items, list):
                raise ValueError("Invalid GIPHY response")
        except HTTPError as error:
            status = 429 if error.code == 429 else 502
            message = "Лимит каталога исчерпан. Попробуйте позже" if status == 429 else "GIPHY сейчас не отвечает"
            return jsonify({"error": message}), status
        except (URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError):
            return jsonify({"error": "GIPHY сейчас не отвечает"}), 502
        response = jsonify({"data": items[:18]})
        response.headers["Cache-Control"] = "private, max-age=30"
        return response

    @app.get("/api/notification-avatars/<int:profile_user_id>")
    def api_notification_avatar(profile_user_id: int) -> Response | tuple[Response, int]:
        token = str(request.args.get("token") or "")
        try:
            payload = URLSafeTimedSerializer(
                str(current_app.config["SECRET_KEY"]), salt="takt-notification-avatar"
            ).loads(token, max_age=172800)
        except (BadSignature, SignatureExpired):
            return jsonify({"error": "Ссылка на аватар недействительна"}), 403
        if not isinstance(payload, dict) or int(payload.get("user_id") or 0) != profile_user_id:
            return jsonify({"error": "Ссылка на аватар недействительна"}), 403
        connection = get_db()
        user = connection.execute("SELECT display_name FROM users WHERE id = ?", (profile_user_id,)).fetchone()
        if not user:
            return jsonify({"error": "Пользователь не найден"}), 404
        stored = connection.execute(
            "SELECT storage_key, content_type FROM profile_avatars WHERE user_id = ?", (profile_user_id,),
        ).fetchone()
        if stored:
            path = Path(str(current_app.config["UPLOAD_FOLDER"])) / "profile-avatars" / str(stored["storage_key"])
            try:
                response = make_response(send_file(path, mimetype=str(stored["content_type"]), conditional=True))
            except OSError:
                # A known portrait temporarily unavailable on disk must not
                # become a successful, day-long cache entry for the fallback.
                response = jsonify({"error": "Фото временно недоступно"})
                response.status_code = 503
                response.headers["Cache-Control"] = "no-store"
                return response
        else:
            response = make_response(generated_notification_avatar(profile_user_id, str(user["display_name"])))
            response.headers["Content-Type"] = "image/png"
        response.headers["Cache-Control"] = "private, max-age=86400, stale-while-revalidate=3600"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/push/config")
    @login_required
    def api_push_config() -> Response:
        enabled = push_configured(current_app.config)
        return jsonify({
            "enabled": enabled,
            "native_android_enabled": fcm_configured(current_app.config),
            "public_key": str(current_app.config.get("VAPID_PUBLIC_KEY") or "") if enabled else "",
            "reason": "" if enabled else "Web Push is not configured on this server",
        })

    @app.put("/api/push/native")
    @login_required
    @csrf_required
    def api_save_native_push_subscription() -> Response | tuple[Response, int]:
        if not fcm_configured(current_app.config):
            return jsonify({"error": "FCM ещё не подключён на сервере"}), 503
        payload = request.get_json(silent=True) or {}
        token = str(payload.get("token") or "").strip()
        platform = str(payload.get("platform") or "android").strip().lower()
        device_id = request_device_id()
        if platform != "android" or not valid_fcm_token(token) or not device_id:
            return jsonify({"error": "Некорректная нативная push-подписка"}), 400
        refresh_secret = secrets.token_urlsafe(32)
        refresh_secret_hash = hashlib.sha256(refresh_secret.encode()).hexdigest()
        now, user_id = utc_now(), int(current_user_id())
        connection = get_db()
        connection.execute(
            "DELETE FROM native_push_subscriptions WHERE token = ? AND (device_id != ? OR platform != 'android')",
            (token, device_id),
        )
        connection.execute(
            """
            INSERT INTO native_push_subscriptions
              (user_id, device_id, platform, token, refresh_secret_hash, read_sync, call_alerts, created_at, last_used_at)
            VALUES (?, ?, 'android', ?, ?, ?, ?, ?, ?)
            ON CONFLICT(device_id, platform) DO UPDATE SET
              user_id = excluded.user_id, token = excluded.token, refresh_secret_hash = excluded.refresh_secret_hash, read_sync = excluded.read_sync,
              call_alerts = excluded.call_alerts, refresh_version = 0,
              last_used_at = excluded.last_used_at
            """,
            (user_id, device_id, token, refresh_secret_hash, int(payload.get("read_sync") is True),
             int(payload.get("call_alerts") is True), now, now),
        )
        connection.commit()
        return jsonify({"ok": True, "enabled": True, "registration_key": refresh_secret, "device_id": device_id})

    @app.post("/api/push/native/call-alert")
    def api_confirm_call_alert() -> Response | tuple[Response, int]:
        # An opaque per-device wakeup only. Call actions, ICE and signalling
        # still require a signed-in participant and use the normal call routes.
        if limited := enforce_request_limit("call-alert", client_network_address(), 120, 60):
            return limited
        payload = request.get_json(silent=True)
        result = None
        if isinstance(payload, dict):
            alert_id, device_id = str(payload.get("alert_id", "")), str(payload.get("device_id", ""))
            if re.fullmatch(r"[0-9a-f]{32}", alert_id) and re.fullmatch(r"[A-Za-z0-9_-]{16,80}", device_id):
                result = takt_calls.confirm_alert(get_db(), alert_id, device_id, quiet_hours_active)
        response = jsonify(result or {})
        response.status_code = 200 if result else 404
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.post("/api/push/native/refresh")
    def api_refresh_native_push_subscription() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        token = str(payload.get("token") or "").strip()
        device_id = str(payload.get("device_id") or "").strip()
        refresh_secret = str(payload.get("registration_key") or "").strip()
        refresh_version = payload.get("refresh_version", 0)
        if type(refresh_version) is not int or not 0 <= refresh_version <= 9007199254740991:
            return jsonify({"error": "Некорректная версия push-токена"}), 400
        if not valid_fcm_token(token) or not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", device_id) or len(refresh_secret) > 160:
            return jsonify({"error": "Некорректное обновление push-токена"}), 400
        connection = get_db()
        # Key rotation and refresh validation/write must be one transaction.
        # Provider/client requests can arrive out of order after network loss.
        connection.execute("BEGIN IMMEDIATE")
        subscription = connection.execute(
            "SELECT id, token, refresh_secret_hash, refresh_version FROM native_push_subscriptions WHERE device_id = ? AND platform = 'android'",
            (device_id,),
        ).fetchone()
        candidate = hashlib.sha256(refresh_secret.encode()).hexdigest()
        if not subscription or not hmac.compare_digest(str(subscription["refresh_secret_hash"]), candidate):
            connection.rollback()
            return jsonify({"error": "Push-устройство не найдено", "code": "PUSH_DEVICE_NOT_FOUND"}), 404
        previous_version = int(subscription["refresh_version"])
        if (refresh_version < previous_version or
                (refresh_version == previous_version and refresh_version > 0 and token != subscription["token"])):
            connection.rollback()
            return jsonify({"error": "Push-токен уже обновлён", "code": "PUSH_REFRESH_SUPERSEDED"}), 409
        connection.execute("DELETE FROM native_push_subscriptions WHERE token = ? AND id != ?", (token, int(subscription["id"])))
        connection.execute(
            "UPDATE native_push_subscriptions SET token = ?, refresh_version = ?, last_used_at = ? WHERE id = ?",
            (token, refresh_version, utc_now(), int(subscription["id"])),
        )
        connection.commit()
        return jsonify({"ok": True})

    @app.delete("/api/push/native")
    @login_required
    @csrf_required
    def api_delete_native_push_subscription() -> Response:
        device_id = request_device_id()
        connection = get_db()
        connection.execute(
            "DELETE FROM native_push_subscriptions WHERE user_id = ? AND device_id = ? AND platform = 'android'",
            (int(current_user_id()), device_id),
        )
        connection.commit()
        return jsonify({"ok": True, "enabled": False})

    @app.post("/api/push/native/test")
    @login_required
    @csrf_required
    def api_test_native_push_subscription() -> Response | tuple[Response, int]:
        if not fcm_configured(current_app.config):
            return jsonify({"error": "FCM ещё не подключён на сервере"}), 503
        connection = get_db()
        subscription = connection.execute(
            "SELECT id, token FROM native_push_subscriptions WHERE user_id = ? AND device_id = ? AND platform = 'android'",
            (int(current_user_id()), request_device_id()),
        ).fetchone()
        if not subscription:
            return jsonify({"error": "FCM-подписка этого устройства не найдена"}), 404
        try:
            send_fcm_push(current_app.config, str(subscription["token"]), {
                "title": "Такт", "body": "Тестовое фоновое уведомление работает",
                "url": "/", "badge_count": 1, "force_show": "true", "user_id": int(current_user_id()),
            })
        except Exception as error:
            if error.__class__.__name__ in {"UnregisteredError", "NotFoundError"}:
                connection.execute("DELETE FROM native_push_subscriptions WHERE id = ?", (int(subscription["id"]),))
                connection.commit()
            return jsonify({"error": "Firebase отклонил тестовое уведомление"}), 502
        connection.execute(
            "UPDATE native_push_subscriptions SET last_used_at = ? WHERE id = ?",
            (utc_now(), int(subscription["id"])),
        )
        connection.commit()
        return jsonify({"ok": True})

    @app.get("/api/notifications/settings")
    @login_required
    def api_notification_settings() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        settings = connection.execute(
            "SELECT quiet_enabled, quiet_start, quiet_end, timezone FROM notification_settings WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        chat_id = request.args.get("chat_id", type=int) or 0
        chat = None
        if chat_id and require_membership(connection, chat_id, user_id):
            chat = connection.execute(
                """
                SELECT chats.id, chats.title,
                       COALESCE(preference.mode, CASE WHEN chats.feed_key IS NOT NULL THEN 'muted' ELSE 'all' END) AS mode
                FROM chats
                LEFT JOIN chat_notification_settings preference
                  ON preference.chat_id = chats.id AND preference.user_id = ?
                WHERE chats.id = ?
                """,
                (user_id, chat_id),
            ).fetchone()
        return jsonify({
            "settings": {
                "quiet_enabled": bool(settings["quiet_enabled"]) if settings else False,
                "quiet_start": settings["quiet_start"] if settings else "22:00",
                "quiet_end": settings["quiet_end"] if settings else "08:00",
                "timezone": settings["timezone"] if settings else "UTC",
            },
            "chat": dict(chat) if chat else None,
        })

    @app.patch("/api/preferences/appearance")
    @login_required
    @csrf_required
    def api_update_appearance() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        theme = str(payload.get("theme") or "")
        message_color = str(payload.get("message_color") or "")
        if theme not in APPEARANCE_THEMES or message_color not in MESSAGE_COLORS:
            return jsonify({"error": "Некорректные настройки оформления"}), 400
        fields = payload.get("fields", ["theme", "message_color"])
        if not isinstance(fields, list) or not fields or any(field not in ("theme", "message_color") for field in fields):
            return jsonify({"error": "Некорректные настройки оформления"}), 400
        user_id, connection = int(current_user_id()), get_db()
        # Compare and write under the same lock: an offline/background retry
        # must not replace a newer appearance saved by another device.
        connection.execute("BEGIN IMMEDIATE")
        current = appearance_for_user(connection, user_id)
        if "expected_updated_at" in payload and payload["expected_updated_at"] != current["updated_at"]:
            connection.rollback()
            return jsonify({"error": "Настройки оформления уже изменились", "code": "APPEARANCE_CONFLICT", "appearance": current}), 409
        if current["theme"] and "theme" not in fields:
            theme = current["theme"]
        if current["message_color"] and "message_color" not in fields:
            message_color = current["message_color"]
        if "expected_updated_at" not in payload and current["updated_at"] is not None:
            # Legacy clients may replay a saved palette after a newer device
            # changed it. Never turn that blind retry into a fresh revision.
            connection.rollback()
            if theme == current["theme"] and message_color == current["message_color"]:
                return jsonify({"appearance": current})
            return jsonify({"error": "Настройки оформления уже изменились", "code": "APPEARANCE_CONFLICT", "appearance": current}), 409
        updated = datetime.now(UTC)
        try:
            previous = datetime.fromisoformat(current["updated_at"] or "")
            if previous.tzinfo is not None and previous >= updated:
                updated = previous + timedelta(microseconds=1)
        except (ValueError, TypeError):
            pass
        updated_at = updated.isoformat(timespec="microseconds")
        connection.execute(
            """
            INSERT INTO user_appearance_settings (user_id, theme, message_color, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme,
              message_color = excluded.message_color, updated_at = excluded.updated_at
            """,
            (user_id, theme, message_color, updated_at),
        )
        appearance = {"theme": theme, "message_color": message_color, "updated_at": updated_at}
        connection.execute(
            "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, NULL, 'presence', ?, ?)",
            (user_id, json.dumps({"appearance": appearance}, ensure_ascii=False, separators=(",", ":")), updated_at),
        )
        connection.commit()
        return jsonify({"appearance": appearance})

    @app.patch("/api/notifications/settings")
    @login_required
    @csrf_required
    def api_update_notification_settings() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        quiet_start = str(payload.get("quiet_start") or "22:00")
        quiet_end = str(payload.get("quiet_end") or "08:00")
        timezone = str(payload.get("timezone") or "UTC").strip()
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", quiet_start) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", quiet_end):
            return jsonify({"error": "Некорректное время тишины или часовой пояс"}), 400
        try:
            ZoneInfo(timezone)
        except (ZoneInfoNotFoundError, ValueError):
            return jsonify({"error": "Некорректное время тишины или часовой пояс"}), 400
        user_id, connection = int(current_user_id()), get_db()
        chat_id = int(payload.get("chat_id") or 0)
        chat_mode = str(payload.get("chat_mode") or "all")
        if chat_id and (chat_mode not in {"all", "mentions", "muted"} or not require_membership(connection, chat_id, user_id)):
            return jsonify({"error": "Некорректные настройки чата"}), 400
        updated_at = utc_now()
        connection.execute(
            """
            INSERT INTO notification_settings (user_id, quiet_enabled, quiet_start, quiet_end, timezone, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET quiet_enabled = excluded.quiet_enabled,
              quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end,
              timezone = excluded.timezone, updated_at = excluded.updated_at
            """,
            (user_id, 1 if payload.get("quiet_enabled") else 0, quiet_start, quiet_end, timezone, updated_at),
        )
        settings_event_cursor = None
        if chat_id:
            connection.execute(
                """
                INSERT INTO chat_notification_settings (user_id, chat_id, mode, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, chat_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at
                """,
                (user_id, chat_id, chat_mode, updated_at),
            )
            settings_event_cursor = connection.execute(
                "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'chat', ?, ?)",
                (user_id, chat_id, event_payload_json({"action": "notification-settings-changed", "mode": chat_mode}), updated_at),
            ).lastrowid
        connection.commit()
        response = api_notification_settings()
        if settings_event_cursor is not None:
            data = response.get_json()
            data["event_cursor"] = int(settings_event_cursor)
            return jsonify(data)
        return response

    @app.put("/api/push/subscription")
    @login_required
    @csrf_required
    def api_save_push_subscription() -> Response | tuple[Response, int]:
        if not push_configured(current_app.config):
            return jsonify({"error": "Фоновые уведомления ещё не подключены на сервере"}), 503
        payload = request.get_json(silent=True) or {}
        subscription = payload.get("subscription") if isinstance(payload.get("subscription"), dict) else {}
        keys = subscription.get("keys") if isinstance(subscription.get("keys"), dict) else {}
        endpoint = str(subscription.get("endpoint") or "").strip()
        p256dh = str(keys.get("p256dh") or "").strip()
        auth = str(keys.get("auth") or "").strip()
        if not valid_push_endpoint(endpoint) or not valid_push_key(p256dh) or not valid_push_key(auth, 128):
            return jsonify({"error": "Некорректная push-подписка"}), 400
        device_id = request_device_id() or f"push-{hashlib.sha256(endpoint.encode()).hexdigest()[:32]}"
        now = utc_now()
        connection = get_db()
        connection.execute(
            """
            INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id,
              device_id = excluded.device_id, p256dh = excluded.p256dh,
              auth = excluded.auth, last_used_at = excluded.last_used_at
            """,
            (int(current_user_id()), device_id, endpoint, p256dh, auth, now, now),
        )
        connection.commit()
        return jsonify({"ok": True, "enabled": True})

    @app.delete("/api/push/subscription")
    @login_required
    @csrf_required
    def api_delete_push_subscription() -> Response | tuple[Response, int]:
        endpoint = str((request.get_json(silent=True) or {}).get("endpoint") or "").strip()
        if not endpoint:
            return jsonify({"error": "Подписка не указана"}), 400
        connection = get_db()
        connection.execute("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", (int(current_user_id()), endpoint))
        connection.commit()
        return jsonify({"ok": True, "enabled": False})

    @app.post("/api/push/test")
    @login_required
    @csrf_required
    def api_test_push() -> Response | tuple[Response, int]:
        if not push_configured(current_app.config):
            return jsonify({"error": "Фоновые уведомления ещё не подключены на сервере"}), 503
        endpoint = str((request.get_json(silent=True) or {}).get("endpoint") or "").strip()
        subscription = get_db().execute(
            "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
            (int(current_user_id()), endpoint),
        ).fetchone()
        if not subscription:
            return jsonify({"error": "Push-подписка этого устройства не найдена"}), 404
        try:
            send_web_push(current_app.config, subscription, {
                "title": "Такт", "body": "Тестовое уведомление работает",
                "user_id": int(current_user_id()), "url": "/", "badge_count": 1, "force_show": True,
            })
        except Exception as error:
            response = getattr(error, "response", None)
            status = int(getattr(response, "status_code", 0) or 0)
            if status in {404, 410}:
                connection = get_db()
                connection.execute("DELETE FROM push_subscriptions WHERE id = ?", (int(subscription["id"]),))
                connection.commit()
            return jsonify({"error": "Служба уведомлений отклонила тестовый push"}), 502
        connection = get_db()
        connection.execute("UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?", (utc_now(), int(subscription["id"])))
        connection.commit()
        return jsonify({"ok": True})

    @app.get("/api/media/favorites")
    @login_required
    def api_media_favorites() -> Response | tuple[Response, int]:
        kind = str(request.args.get("kind", "")).strip()
        if kind and kind not in {"gif", "sticker"}:
            return jsonify({"error": "Неизвестный тип медиа"}), 400
        connection = get_db()
        parameters: tuple[object, ...] = (int(current_user_id()),)
        condition = "user_id = ?"
        # Older clients discard the provider and resend every favorite through
        # GIPHY. They must keep their existing list until they opt into HoTS.
        if request.args.get("include") != "takt":
            condition += " AND provider = 'giphy'"
        if kind:
            condition += " AND kind = ?"
            parameters += (kind,)
        rows = connection.execute(
            f"SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE {condition} ORDER BY created_at DESC",
            parameters,
        ).fetchall()
        favorites = [dict(row) for row in rows]
        if not kind and request.args.get("emoji") == "1":
            for row in connection.execute("SELECT emoji, created_at FROM emoji_favorites WHERE user_id = ? ORDER BY created_at DESC", (int(current_user_id()),)):
                item = takt_hero_packs.emoji_favorite(row['emoji'])
                if item:
                    favorites.append({**item, 'created_at': row['created_at']})
            favorites.sort(key=lambda item: item['created_at'], reverse=True)
        return jsonify({"favorites": favorites})

    @app.route("/api/emoji/favorites", methods=["PUT", "DELETE"])
    @login_required
    @csrf_required
    def api_emoji_favorite() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True)
        item = takt_hero_packs.emoji_favorite(payload.get('emoji') if isinstance(payload, dict) else None)
        if item is None:
            return jsonify({"error": "Неизвестный эмодзи"}), 400
        user_id, connection = int(current_user_id()), get_db()
        if request.method == 'DELETE':
            cursor = connection.execute("DELETE FROM emoji_favorites WHERE user_id = ? AND emoji = ?", (user_id, item['provider_id']))
            connection.commit()
            return jsonify({'ok': True, 'deleted': bool(cursor.rowcount)})
        connection.execute("INSERT INTO emoji_favorites (user_id, emoji, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id, emoji) DO UPDATE SET created_at=excluded.created_at", (user_id, item['provider_id'], utc_now()))
        connection.commit()
        return jsonify({'favorite': item})

    @app.route("/api/media/favorites/giphy/<provider_id>", methods=["PUT", "DELETE"])
    @login_required
    @csrf_required
    def api_media_favorite(provider_id: str) -> Response | tuple[Response, int]:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", provider_id):
            return jsonify({"error": "Некорректный идентификатор медиа"}), 400
        user_id, connection = int(current_user_id()), get_db()
        if request.method == "DELETE":
            cursor = connection.execute(
                "DELETE FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?",
                (user_id, provider_id),
            )
            connection.commit()
            return jsonify({"ok": True, "deleted": bool(cursor.rowcount)})

        payload = request.get_json(silent=True) or {}
        kind = str(payload.get("kind", ""))
        media_url = valid_giphy_url(payload.get("url"))
        preview_url = valid_giphy_url(payload.get("preview_url") or media_url)
        title = str(payload.get("title", "")).strip()
        if kind not in {"gif", "sticker"} or media_url is None or preview_url is None:
            return jsonify({"error": "Некорректные данные GIF или стикера"}), 400
        if len(title) > 160:
            return jsonify({"error": "Название медиа слишком длинное"}), 400

        dimensions: dict[str, int | None] = {}
        for field in ("width", "height"):
            raw_value = payload.get(field)
            if raw_value in (None, ""):
                dimensions[field] = None
                continue
            try:
                value = int(raw_value)
            except (TypeError, ValueError):
                return jsonify({"error": "Некорректный размер медиа"}), 400
            if isinstance(raw_value, bool) or (isinstance(raw_value, float) and not raw_value.is_integer()) or not 1 <= value <= 4096:
                return jsonify({"error": "Некорректный размер медиа"}), 400
            dimensions[field] = value

        created_at = utc_now()
        connection.execute(
            """INSERT INTO media_favorites
               (user_id, provider, provider_id, kind, url, preview_url, title, width, height, created_at)
               VALUES (?, 'giphy', ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, provider, provider_id) DO UPDATE SET
                 kind = excluded.kind, url = excluded.url, preview_url = excluded.preview_url,
                 title = excluded.title, width = excluded.width, height = excluded.height,
                 created_at = excluded.created_at""",
            (user_id, provider_id, kind, media_url, preview_url, title, dimensions["width"], dimensions["height"], created_at),
        )
        connection.commit()
        row = connection.execute(
            "SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?",
            (user_id, provider_id),
        ).fetchone()
        return jsonify({"favorite": dict(row)})

    @app.route("/api/media/favorites/takt/<provider_id>", methods=["PUT", "DELETE"])
    @login_required
    @csrf_required
    def api_hero_sticker_favorite(provider_id: str) -> Response | tuple[Response, int]:
        media = takt_hero_packs.sticker_media(provider_id)
        if media is None:
            return jsonify({"error": "Неизвестный стикер"}), 400
        user_id, connection = int(current_user_id()), get_db()
        if request.method == "DELETE":
            cursor = connection.execute(
                "DELETE FROM media_favorites WHERE user_id = ? AND provider = 'takt' AND provider_id = ?",
                (user_id, provider_id),
            )
            connection.commit()
            return jsonify({"ok": True, "deleted": bool(cursor.rowcount)})
        payload = request.get_json(silent=True) or {}
        if not isinstance(payload, dict) or payload.get("kind") != "sticker":
            return jsonify({"error": "Некорректный тип стикера"}), 400
        # Resolve every artwork field from the trusted pack, exactly as sending
        # does. Never persist a caller's URL, title or dimensions as a hero.
        connection.execute(
            """INSERT INTO media_favorites
               (user_id, provider, provider_id, kind, url, preview_url, title, width, height, created_at)
               VALUES (?, 'takt', ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, provider, provider_id) DO UPDATE SET
                 kind = excluded.kind, url = excluded.url, preview_url = excluded.preview_url,
                 title = excluded.title, width = excluded.width, height = excluded.height,
                 created_at = excluded.created_at""",
            (user_id, provider_id, media['kind'], media['url'], media['preview_url'], media['title'],
             media['width'], media['height'], utc_now()),
        )
        connection.commit()
        row = connection.execute(
            "SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND provider = 'takt' AND provider_id = ?",
            (user_id, provider_id),
        ).fetchone()
        return jsonify({"favorite": dict(row)})

    @app.post("/api/sessions/renew")
    @login_required
    @csrf_required
    def api_renew_session() -> Response | tuple[Response, int]:
        user_id = current_user_id()
        if user_id is None:
            return jsonify({"error": "Войдите в Такт", "code": "AUTH_REQUIRED"}), 401
        connection = get_db()
        device = touch_app_session(connection, int(user_id), renew=True)
        connection.commit()
        return jsonify({"authenticated": True, "hosted_auth": False, "session_id": device["id"] if device else None})

    @app.post("/api/auth/register")
    def api_register() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        username = normalize_username(str(payload.get("username", "")))
        display_name, password = str(payload.get("display_name", "")).strip(), str(payload.get("password", ""))
        client_address = client_network_address()
        limited = enforce_request_limit("auth-register", client_address, 5, 3600)
        if limited:
            return limited
        if not valid_username(username):
            return jsonify({"error": "Логин: 3–32 буквы, цифры или _"}), 400
        if not 2 <= len(display_name) <= 60:
            return jsonify({"error": "Укажите имя длиной от 2 до 60 символов"}), 400
        if not 8 <= len(password) <= 1024:
            return jsonify({"error": "Пароль должен содержать от 8 до 1024 символов"}), 400
        leaked = takt_identity.check_password(password)
        if warning := takt_identity.leak_warning(leaked, payload, password):
            return jsonify(warning), 409
        connection = get_db()
        try:
            cursor = connection.execute(
                "INSERT INTO users (username, display_name, avatar, password_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (username, display_name, avatar_for(display_name), generate_password_hash(password), utc_now(), utc_now()),
            )
            takt_identity.remember(connection, cursor.lastrowid, leaked, password=password, changed=True)
            if 'ticket' in payload and not takt_identity.link_google(connection, cursor.lastrowid, payload, 'register'):
                connection.rollback()
                return jsonify({'error': 'Не удалось привязать Google. Повторите вход или проверьте привязку.'}), 409
            takt_admin.registration(connection, cursor.lastrowid, payload, client_address, utc_now())
            connection.commit()
        except sqlite3.IntegrityError:
            connection.rollback()
            return jsonify({"error": "Этот логин уже занят"}), 409
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(cursor.lastrowid))}), 201

    @app.post("/api/auth/login")
    def api_login() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        username, password = normalize_username(str(payload.get("username", ""))), str(payload.get("password", ""))
        client_address = client_network_address()
        limited = enforce_request_limit("auth-login-ip", client_address, 30, 300)
        if limited:
            return limited
        limited = enforce_request_limit("auth-login-account", username or "invalid", 10, 300)
        if limited:
            return limited
        connection = get_db()
        user = connection.execute("SELECT id, password_hash FROM users WHERE username = ? AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)", (username,)).fetchone()
        if len(password) > 1024 or not user or not user["password_hash"] or not check_password_hash(user["password_hash"], password):
            return jsonify({"error": "Неверный логин или пароль"}), 401
        leaked = takt_identity.check_password(password)
        # Keep the expensive password check outside SQLite's writer lock, then
        # bind the new session only if that exact credential is still current.
        # Recovery/password change/deletion and session creation must serialize;
        # otherwise an in-flight old-password login can undo their revocation.
        connection.execute("BEGIN IMMEDIATE")
        current = connection.execute(
            """SELECT password_hash FROM users WHERE id = ? AND username = ?
               AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)""",
            (int(user["id"]), username),
        ).fetchone()
        if not current or current["password_hash"] != user["password_hash"]:
            connection.rollback()
            return jsonify({"error": "Неверный логин или пароль"}), 401
        if error := takt_identity.require_factor(connection, user['id'], payload):
            return jsonify(error), 403
        takt_identity.remember(connection, user['id'], leaked, password=password)
        reactivate_next_session_inbox(connection, int(user["id"]))
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(user["id"]))})

    @app.post("/api/auth/demo")
    def api_demo() -> Response | tuple[Response, int]:
        limited = enforce_request_limit("auth-demo", client_network_address(), 30, 60)
        if limited:
            return limited
        if not app.config["DEMO_MODE"]:
            return jsonify({"error": "Демонстрационный вход отключён"}), 404
        connection = get_db()
        user = connection.execute("SELECT id FROM users WHERE username = 'alexey'").fetchone()
        if not user:
            return jsonify({"error": "Демонстрационный аккаунт недоступен"}), 404
        connection.execute("BEGIN IMMEDIATE")
        if error := takt_identity.require_factor(connection, user['id'], request.get_json(silent=True) or {}):
            return jsonify(error), 403
        reactivate_next_session_inbox(connection, int(user["id"]))
        return jsonify({"authenticated": True, "csrf_token": establish_session(int(user["id"]))})

    @app.post("/api/auth/logout")
    @login_required
    @csrf_required
    def api_logout() -> Response:
        connection = get_db()
        device_id = request_device_id()
        if device_id:
            connection.execute(
                "DELETE FROM push_subscriptions WHERE user_id = ? AND device_id = ?",
                (int(current_user_id()), device_id),
            )
        connection.execute(
            "DELETE FROM native_push_subscriptions WHERE user_id = ? AND device_id = ? AND platform = 'android'",
            (int(current_user_id()), device_id),
        )
        connection.commit()
        connection.execute("UPDATE app_session_bindings SET revoked_at = ? WHERE token_hash = ? AND user_id = ?",
                           (utc_now(), hashlib.sha256(str(session.get("csrf_token", "")).encode()).hexdigest(), int(current_user_id())))
        connection.commit()
        session.clear()
        return jsonify({"ok": True})

    def end_open_calls(connection, chat_id, now):
        for prior in connection.execute(
            "SELECT id FROM calls WHERE chat_id=? AND status IN ('ringing','active')", (chat_id,),
        ).fetchall():
            connection.execute("DELETE FROM call_signals WHERE call_id=?", (prior["id"],))
            emit_chat_event(connection, chat_id, "call", {"call_id":prior["id"], "status":"ended"})
        connection.execute("UPDATE calls SET status = 'ended', ended_at = ? WHERE chat_id = ? AND status IN ('ringing', 'active')", (now, chat_id))

    def expire_calls(connection: sqlite3.Connection, user_id: int, call_id: str | None = None) -> None:
        if takt_calls.expire(connection, user_id, call_id=call_id, prefix=CALL_EVENT_PREFIX,
                             notify=notify_chat_members, emit=emit_chat_event):
            connection.commit()

    register_state_routes(
        app, expire_calls=expire_calls, login_required=login_required, current_user_id=current_user_id, get_db=lambda: get_db(),
        ensure_saved_chat=ensure_saved_chat, request_supports_feeds=request_supports_feeds,
        ensure_test_companion=ensure_test_companion, reactivate_due_inbox=reactivate_due_inbox,
        chat_summary_batch=chat_summary_batch, chat_for_user=lambda *args: chat_for_user(*args),
        notification_avatar_url=notification_avatar_url, system_event_label=system_event_label,
        provider_media_from_body=provider_media_from_body, plain_message_summary=plain_message_summary,
        serialize_user=serialize_user, appearance_for_user=appearance_for_user,
    )

    @app.get("/api/feeds")
    @login_required
    def api_feeds() -> Response:
        connection = get_db()
        feeds = takt_feeds.catalog(connection, int(current_user_id())) if current_app.config["FEEDS_ENABLED"] else []
        connection.commit()
        return jsonify({"feeds": feeds})

    @app.post("/api/feeds/<key>/subscribe")
    @login_required
    @csrf_required
    def api_subscribe_feed(key: str) -> Response | tuple[Response, int]:
        if not current_app.config["FEEDS_ENABLED"] or key not in takt_feeds.FEEDS:
            return jsonify({"error": "Лента не найдена"}), 404
        connection, user_id = get_db(), int(current_user_id())
        chat_id = takt_feeds.subscribe(connection, key, user_id)
        connection.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'chat',?,?)",
                           (user_id, chat_id, event_payload_json({"action": "feed-subscribed", "user_id": user_id}), utc_now()))
        connection.commit()
        row = connection.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
        return jsonify({"chat": chat_for_user(connection, row, user_id)})

    register_realtime_routes(
        app, release_poll=close_db, session_binding=session_binding, login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        get_db=get_db, session_credentials_revoked=session_credentials_revoked,
        request_supports_feeds=request_supports_feeds, utc_now=utc_now, record_delivery_latency_batch=record_delivery_latency_batch,
        user_is_online=user_is_online, emit_presence_event=emit_presence_event, require_membership=require_membership,
        feed_write_response=feed_write_response, blocked_response=blocked_response, emit_chat_event=emit_chat_event,
    )

    @app.post("/api/metrics")
    @login_required
    @csrf_required
    def api_operational_metrics() -> Response | tuple[Response, int]:
        payload = request.get_json(silent=True) or {}
        raw_samples = payload.get("samples")
        if not isinstance(raw_samples, list) or not raw_samples or len(raw_samples) > 20:
            return jsonify({"error": "Ожидается от 1 до 20 технических метрик"}), 400
        samples = [normalize_operational_metric(sample, client_only=True) for sample in raw_samples]
        if any(sample is None for sample in samples):
            return jsonify({"error": "Неизвестная техническая метрика"}), 400
        connection = get_db()
        accepted = 0
        platform, release = operational_metric_cohort(payload.get('platform'), payload.get('release'))
        if release != 'unknown':
            # Versions are client-supplied: bound cardinality even for an abusive authenticated client.
            hour = int(time.time()) // 3600 * 3600
            versions = {row['release'] for row in connection.execute(
                "SELECT DISTINCT release FROM operational_latency_histograms WHERE bucket_start = ? AND platform = ? AND release != 'unknown' LIMIT 16",
                (hour, platform))}
            if len(versions) >= 16 and release not in versions:
                release = 'unknown'
        for sample in samples:
            if sample and record_operational_metric(connection, *sample, platform=platform, release=release):
                accepted += 1
        connection.commit()
        return jsonify({"accepted": accepted})

    @app.get("/api/users")
    @login_required
    def api_users() -> Response:
        user_id, query = int(current_user_id()), request.args.get("q", "").strip()
        needle = query.casefold().lstrip("@")[:100]
        if not needle:
            return jsonify({"users": []})
        rows = get_db().execute(
            """SELECT id, username, display_name, avatar FROM users
               WHERE id != ? AND COALESCE(platform_user_id,'') NOT LIKE 'takt:feed:%'
                 AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)
                 AND (instr(takt_casefold(username), ?) > 0 OR instr(takt_casefold(display_name), ?) > 0)
               ORDER BY (takt_casefold(username) = ?) DESC, display_name, id LIMIT 12""",
            (user_id, needle, needle, needle),
        ).fetchall()
        return jsonify({"users": [serialize_user(row) for row in rows]})

    @app.route("/api/users/<int:profile_user_id>/block", methods=["PUT", "DELETE"])
    @login_required
    @csrf_required
    def api_user_block(profile_user_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if profile_user_id == user_id:
            return jsonify({"error": "Нельзя заблокировать самого себя"}), 400
        peer = connection.execute("SELECT id FROM users WHERE id = ?", (profile_user_id,)).fetchone()
        if not peer:
            return jsonify({"error": "Пользователь не найден"}), 404
        chats = connection.execute(
            """
            SELECT c.id FROM chats c
            JOIN chat_members mine ON mine.chat_id = c.id AND mine.user_id = ? AND mine.removed_at IS NULL
            JOIN chat_members theirs ON theirs.chat_id = c.id AND theirs.user_id = ? AND theirs.removed_at IS NULL
            WHERE c.kind = 'direct'
            """,
            (user_id, profile_user_id),
        ).fetchall()
        if not chats:
            return jsonify({"error": "Общий диалог не найден"}), 404
        now = utc_now()
        if request.method == "PUT":
            changed = connection.execute(
                "INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
                (user_id, profile_user_id, now),
            ).rowcount
            action = "blocked"
        else:
            changed = connection.execute(
                "DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?",
                (user_id, profile_user_id),
            ).rowcount
            action = "unblocked"
        if changed:
            for chat in chats:
                if action == "blocked":
                    end_open_calls(connection, int(chat["id"]), now)
                cursor = connection.execute(
                    "INSERT INTO messages (chat_id, sender_id, body, kind, client_id, created_at) VALUES (?, ?, ?, 'system', ?, ?)",
                    (int(chat["id"]), user_id, f"{BLOCK_EVENT_PREFIX}{user_id}:{action}", f"block-{user_id}-{profile_user_id}-{action}-{now}", now),
                )
                notify_chat_members(connection, int(chat["id"]), int(cursor.lastrowid), user_id, now)
        connection.commit()
        if changed and action == "blocked":
            start_call_alerts(app.config, wake=True)
        return jsonify({"ok": True, "changed": bool(changed), **block_state(connection, user_id, profile_user_id)})

    @app.post("/api/chats")
    @login_required
    @csrf_required
    def api_create_chat() -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        payload = request.get_json(silent=True) or {}
        kind, raw_usernames = str(payload.get("kind", "direct")), payload.get("usernames", [])
        if isinstance(raw_usernames, str):
            raw_usernames = raw_usernames.split(",")
        usernames = sorted({normalize_username(str(value)) for value in raw_usernames if str(value).strip()})
        if kind not in {"direct", "group"}:
            return jsonify({"error": "Неизвестный тип чата"}), 400
        if (kind == "direct" and len(usernames) != 1) or (kind == "group" and not usernames):
            return jsonify({"error": "Выберите участников чата"}), 400
        if kind == "group" and len(usernames) >= 100:
            return jsonify({"error": "В группе может быть не более 100 участников"}), 409
        if kind == "group":
            connection.execute("BEGIN IMMEDIATE")
        placeholders = ",".join("?" for _ in usernames)
        rows = connection.execute(f"SELECT id, username, display_name, avatar FROM users WHERE username IN ({placeholders}) AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)", usernames).fetchall()
        if len(rows) != len(usernames) or any(row["id"] == user_id for row in rows):
            return jsonify({"error": "Один или несколько пользователей не найдены"}), 404
        if kind == "direct":
            other_id = int(rows[0]["id"])
            existing = connection.execute(
                """
                SELECT cm.chat_id FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
                WHERE c.kind = 'direct' AND cm.user_id IN (?, ?) AND cm.removed_at IS NULL
                GROUP BY cm.chat_id HAVING COUNT(*) = 2 AND COUNT(DISTINCT cm.user_id) = 2 LIMIT 1
                """, (user_id, other_id),
            ).fetchone()
            if existing:
                chat = connection.execute("SELECT * FROM chats WHERE id = ?", (existing["chat_id"],)).fetchone()
                return jsonify({"chat": chat_for_user(connection, chat, user_id), "existing": True})
            title, avatar = "Личный диалог", rows[0]["avatar"]
        else:
            title = str(payload.get("title", "")).strip()
            if not 2 <= len(title) <= 80:
                return jsonify({"error": "Название группы: от 2 до 80 символов"}), 400
            avatar = avatar_for(title)
        created_at = utc_now()
        cursor = connection.execute("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES (?, ?, ?, 'blue', ?)", (title, kind, avatar, created_at))
        chat_id = int(cursor.lastrowid)
        member_ids = [user_id, *[int(row["id"]) for row in rows]]
        # Like later admissions, give the first members a shared event floor.
        # In particular an SQLite chat id may have belonged to a deleted group.
        events_after = connection.execute("SELECT COALESCE(MAX(id),0) FROM realtime_events").fetchone()[0] if kind == "group" else 0
        connection.executemany(
            "INSERT INTO chat_members (chat_id, user_id, role, joined_at, events_after) VALUES (?, ?, ?, ?, ?)",
            [(chat_id, member, "admin" if member == user_id else "member", created_at, events_after) for member in member_ids],
        )
        if kind == "group":
            connection.execute("INSERT INTO group_policy(chat_id,owner_id) VALUES(?,?)", (chat_id, user_id))
            emit_chat_event(connection, chat_id, "chat", {"action": "group-members"}, excluded_user_id=user_id)
        connection.commit()
        chat = connection.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
        return jsonify({"chat": chat_for_user(connection, chat, user_id), "existing": False}), 201

    @app.get("/api/chats/trash")
    @login_required
    def api_chat_trash() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        rows = connection.execute(
            """
            SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
                   cm.role AS current_role, cm.trashed_at,
                   (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id AND members.removed_at IS NULL) AS member_count,
                   m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind,
                   m.created_at AS updated_at, m.sender_id AS last_sender_id,
                   last_sender.display_name AS last_sender, 0 AS unread_count
            FROM chats c
            JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
              AND cm.trashed_at IS NOT NULL AND cm.removed_at IS NULL
            LEFT JOIN messages m ON m.id = (
              SELECT id FROM messages INDEXED BY idx_messages_chat_created WHERE chat_id = c.id AND id>cm.history_after AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1
            )
            LEFT JOIN users last_sender ON last_sender.id = m.sender_id
            WHERE (? OR c.feed_key IS NULL)
            ORDER BY cm.trashed_at DESC, c.id DESC
            """,
            (user_id, request_supports_feeds()),
        ).fetchall()
        summaries = chat_summary_batch(connection, rows, user_id)
        return jsonify({"chats": [chat_for_user(connection, row, user_id, summaries) for row in rows]})

    @app.post("/api/chats/<int:chat_id>/trash")
    @login_required
    @csrf_required
    def api_trash_chat(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        saved = connection.execute(
            "SELECT 1 FROM chats WHERE id = ? AND saved_owner_id = ?", (chat_id, user_id),
        ).fetchone()
        if saved:
            return jsonify({"error": "Избранное нельзя переместить в корзину"}), 409
        changed = connection.execute(
            """UPDATE chat_members SET trashed_at = ?
               WHERE chat_id = ? AND user_id = ? AND removed_at IS NULL AND trashed_at IS NULL""",
            (utc_now(), chat_id, user_id),
        )
        if not changed.rowcount:
            return jsonify({"error": "Диалог не найден"}), 404
        connection.execute(
            "UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE user_id = ? AND chat_id = ? AND status IN ('active', 'later')",
            (user_id, chat_id),
        )
        connection.commit()
        return jsonify({"ok": True})

    @app.post("/api/chats/<int:chat_id>/restore")
    @login_required
    @csrf_required
    def api_restore_chat(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        changed = connection.execute(
            """UPDATE chat_members SET trashed_at = NULL
               WHERE chat_id = ? AND user_id = ? AND removed_at IS NULL AND trashed_at IS NOT NULL""",
            (chat_id, user_id),
        )
        if not changed.rowcount:
            return jsonify({"error": "Диалог не найден в корзине"}), 404
        connection.commit()
        return jsonify({"ok": True})

    @app.post("/api/chats/<int:chat_id>/unread")
    @login_required
    @csrf_required
    def api_mark_chat_unread(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        membership = connection.execute(
            "SELECT history_after FROM chat_members WHERE chat_id = ? AND user_id = ? AND trashed_at IS NULL AND removed_at IS NULL",
            (chat_id, user_id),
        ).fetchone()
        if not membership:
            return jsonify({"error": "Диалог не найден"}), 404
        latest_incoming = connection.execute(
            "SELECT MAX(id) AS id FROM messages WHERE chat_id=? AND sender_id!=? AND id>? AND deleted_at IS NULL",
            (chat_id, user_id, membership["history_after"])
        ).fetchone()
        message_id = int(latest_incoming["id"] or 0) if latest_incoming else 0
        if not message_id:
            return jsonify({"error": "В диалоге пока нечего отмечать"}), 400
        now = utc_now()
        connection.execute(
            """INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(user_id, chat_id) DO UPDATE SET
                 last_read_message_id = excluded.last_read_message_id, updated_at = excluded.updated_at""",
            (user_id, chat_id, max(0, message_id - 1), now),
        )
        connection.commit()
        return jsonify({"ok": True, "unread_count": 1})

    @app.delete("/api/chats/<int:chat_id>")
    @login_required
    @csrf_required
    def api_delete_chat_for_user(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        connection.execute("BEGIN IMMEDIATE")
        membership = connection.execute(
            """SELECT cm.role, cm.trashed_at, c.kind, c.saved_owner_id, c.feed_key
               FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
               WHERE cm.chat_id = ? AND cm.user_id = ? AND cm.removed_at IS NULL""",
            (chat_id, user_id),
        ).fetchone()
        if membership and int(membership["saved_owner_id"] or 0) == user_id:
            return jsonify({"error": "Избранное нельзя удалить"}), 409
        if not membership or not membership["trashed_at"]:
            return jsonify({"error": "Сначала переместите диалог в корзину"}), 409
        now = utc_now()
        group = membership["kind"] == "group" and membership["feed_key"] is None
        if group and membership["role"] == "admin" and not leave_admin_role(connection, chat_id, user_id, now, leaving=True):
            return jsonify({"error": "Перед выходом назначьте другого администратора"}), 409
        connection.execute(
            "UPDATE chat_members SET trashed_at = NULL, removed_at = ? WHERE chat_id = ? AND user_id = ?",
            (now, chat_id, user_id),
        )
        if group:
            revoke_group_access(connection, chat_id, user_id, now)
            emit_chat_event(connection, chat_id, "chat", {"action": "group-members"})
        else:
            for table in ("inbox_items", "drafts", "chat_read_state", "chat_notification_settings"):
                connection.execute(f"DELETE FROM {table} WHERE chat_id = ? AND user_id = ?", (chat_id, user_id))
        remaining = int(connection.execute(
            "SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL", (chat_id,)
        ).fetchone()["total"])
        if not remaining:
            connection.execute("DELETE FROM chats WHERE id = ?", (chat_id,))
        connection.commit()
        return jsonify({"ok": True})

    register_conversation_reads(
        app, login_required=login_required, current_user_id=current_user_id, get_db=get_db,
        require_membership=require_membership, request_device_id=request_device_id, utc_now=utc_now,
        record_delivery_latency_batch=record_delivery_latency_batch, emit_chat_event=emit_chat_event,
        schedule_notification_read_sync=schedule_notification_read_sync,
        message_select=lambda where: message_select(where, chat_page=True),
        message_links=message_links, serialize_message=serialize_message, chat_for_user=chat_for_user,
        pinned_messages_for_chat=pinned_messages_for_chat,
    )

    register_message_publication(
        app, login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        get_db=get_db, session_credentials_revoked=session_credentials_revoked, utc_now=utc_now,
        respond_as_test_companion=respond_as_test_companion, notify_chat_members=notify_chat_members,
        enqueue_message_push=enqueue_message_push,
        schedule_push_for_message=lambda *args: schedule_push_for_message(*args),
    )

    register_attachment_routes(
        app, login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        get_db=get_db, feed_write_response=feed_write_response,
        blocked_response=blocked_response, session_credentials_revoked=session_credentials_revoked,
        message_select=message_select, serialize_message=serialize_message,
        utc_now=utc_now, save_uploaded_file_once=lambda upload, target, limit: save_uploaded_file_once(upload, target, limit),
        unlink_if_available=unlink_if_available, respond_as_test_companion=respond_as_test_companion,
        notify_chat_members=notify_chat_members, enqueue_message_push=enqueue_message_push, emit_chat_event=emit_chat_event,
        schedule_push_for_message=schedule_push_for_message,
        message_text_limit=MESSAGE_TEXT_MAX_CHARACTERS, album_limit=MEDIA_GROUP_MAX_ATTACHMENTS,
    )

    register_message_actions(
        app, login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        get_db=get_db, utc_now=utc_now, session_credentials_revoked=session_credentials_revoked,
        emit_chat_event=emit_chat_event, emit_draft_event=emit_draft_event,
        enqueue_reaction_notification=enqueue_reaction_notification, normalize_reminder=normalize_reminder,
        start_push_queue=lambda *args, **kwargs: start_push_queue(*args, **kwargs),
    )

    register_group_routes(
        app, login_required=login_required, csrf_required=csrf_required, current_user_id=current_user_id,
        get_db=get_db, utc_now=utc_now, emit_chat_event=emit_chat_event, normalize_username=normalize_username,
    )

    @app.get("/api/sessions")
    @login_required
    def api_sessions() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        touch_app_session(connection, user_id)
        connection.commit()
        current_id = request_device_id()
        rows = connection.execute("SELECT id, label, public_key, created_at, last_seen, revoked_at FROM app_sessions WHERE user_id = ? ORDER BY last_seen DESC", (user_id,)).fetchall()
        return jsonify({
            "can_end_others": True,
            "sessions": [dict(row) | {"current": row["id"] == current_id} for row in rows],
        })

    @app.get("/api/e2ee/devices")
    @login_required
    def api_e2ee_devices() -> Response:
        user_id, current_id = int(current_user_id()), request_device_id()
        rows = get_db().execute(
            """
            SELECT device.device_id, device.identity_key, device.cipher_suite, device.status,
                   device.created_at, device.approved_at, device.approved_by_device_id,
                   device.revoked_at, session.label, session.last_seen,
                   (SELECT COUNT(*) FROM mls_key_packages package
                    WHERE package.device_id = device.device_id AND package.claimed_at IS NULL
                      AND package.expires_at > ?) AS available_key_packages
            FROM e2ee_devices device
            LEFT JOIN app_sessions session ON session.id = device.device_id
            WHERE device.user_id = ? ORDER BY device.created_at
            """,
            (utc_now(), user_id),
        ).fetchall()
        return jsonify({
            "protocol": "MLS 1.0", "cipher_suite": MLS_CIPHER_SUITE,
            "devices": [dict(row) | {"current": row["device_id"] == current_id} for row in rows],
        })

    @app.put("/api/e2ee/devices/current")
    @login_required
    @csrf_required
    def api_register_e2ee_device() -> Response | tuple[Response, int]:
        user_id, device_id = int(current_user_id()), request_device_id()
        if not device_id:
            return jsonify({"error": "Не удалось определить это устройство", "code": "DEVICE_REQUIRED"}), 400
        payload = request.get_json(silent=True) or {}
        identity = canonical_base64url(payload.get("identity_key"), 32, 128)
        credential = canonical_base64url(payload.get("credential"), 32, 4096)
        suite = str(payload.get("cipher_suite") or MLS_CIPHER_SUITE)
        packages = payload.get("key_packages")
        if not identity or not credential or suite != MLS_CIPHER_SUITE or not isinstance(packages, list) or not 1 <= len(packages) <= 50:
            return jsonify({"error": "Некорректные MLS-ключи устройства", "code": "INVALID_KEY_MATERIAL"}), 400
        parsed_packages: list[tuple[str, str, str]] = []
        references: set[str] = set()
        for item in packages:
            if not isinstance(item, dict):
                return jsonify({"error": "Некорректный MLS KeyPackage", "code": "INVALID_KEY_PACKAGE"}), 400
            encoded = canonical_base64url(item.get("data"), 64, 65536)
            expires_at = mls_key_package_expiry(item.get("expires_at"))
            if not encoded or not expires_at:
                return jsonify({"error": "Некорректный или просроченный MLS KeyPackage", "code": "INVALID_KEY_PACKAGE"}), 400
            reference = hashlib.sha256(encoded[1]).hexdigest()
            if reference in references:
                return jsonify({"error": "MLS KeyPackage повторяется", "code": "DUPLICATE_KEY_PACKAGE"}), 400
            references.add(reference)
            parsed_packages.append((reference, encoded[0], expires_at))

        connection, now = get_db(), utc_now()
        connection.execute("DELETE FROM mls_key_packages WHERE user_id = ? AND expires_at <= ?", (user_id, now))
        retained = connection.execute("SELECT reference, device_id FROM mls_key_packages WHERE user_id = ?", (user_id,)).fetchall()
        new_count = len(references - {row["reference"] for row in retained})
        if len(retained) + new_count > 500 or sum(row["device_id"] == device_id for row in retained) + new_count > 100:
            return jsonify({"error": "Достигнут лимит KeyPackage", "code": "KEY_PACKAGE_QUOTA"}), 409
        existing = connection.execute(
            "SELECT identity_key, status FROM e2ee_devices WHERE device_id = ? AND user_id = ?", (device_id, user_id)
        ).fetchone()
        if existing and existing["identity_key"] != identity[0]:
            return jsonify({"error": "Ключ устройства изменился. Сначала отзовите прежнее устройство.", "code": "IDENTITY_KEY_CHANGED"}), 409
        if existing and existing["status"] == "revoked":
            return jsonify({"error": "E2EE-устройство отозвано", "code": "DEVICE_REVOKED"}), 409
        created = existing is None
        if created:
            active_count = connection.execute(
                "SELECT COUNT(*) AS total FROM e2ee_devices WHERE user_id = ?", (user_id,)
            ).fetchone()["total"]
            status = "active" if not active_count else "pending"
            challenge = secrets.token_urlsafe(18)
            connection.execute(
                """
                INSERT INTO e2ee_devices
                    (device_id, user_id, identity_key, credential, cipher_suite, status,
                     approval_challenge, created_at, approved_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (device_id, user_id, identity[0], credential[0], suite, status, challenge, now, now if status == "active" else None),
            )
        else:
            status = str(existing["status"])
            connection.execute(
                "UPDATE e2ee_devices SET credential = ?, cipher_suite = ? WHERE device_id = ? AND user_id = ?",
                (credential[0], suite, device_id, user_id),
            )
            challenge = connection.execute(
                "SELECT approval_challenge FROM e2ee_devices WHERE device_id = ?", (device_id,)
            ).fetchone()["approval_challenge"]
        for reference, encoded, expires_at in parsed_packages:
            connection.execute(
                """
                INSERT OR IGNORE INTO mls_key_packages
                    (reference, user_id, device_id, cipher_suite, key_package, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (reference, user_id, device_id, suite, encoded, now, expires_at),
            )
        connection.commit()
        available = connection.execute(
            "SELECT COUNT(*) AS total FROM mls_key_packages WHERE device_id = ? AND claimed_at IS NULL AND expires_at > ?",
            (device_id, now),
        ).fetchone()["total"]
        return jsonify({
            "device": {"device_id": device_id, "status": status, "identity_key": identity[0], "cipher_suite": suite,
                       "available_key_packages": available},
            "approval_required": status == "pending",
            "approval_challenge": challenge if status == "pending" else None,
        }), 201 if created else 200

    @app.patch("/api/e2ee/devices/<device_id>/approve")
    @login_required
    @csrf_required
    def api_approve_e2ee_device(device_id: str) -> Response | tuple[Response, int]:
        user_id, approver_id = int(current_user_id()), request_device_id()
        connection = get_db()
        approver = connection.execute(
            "SELECT identity_key FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'", (approver_id, user_id)
        ).fetchone()
        target = connection.execute(
            "SELECT approval_challenge, status, identity_key FROM e2ee_devices WHERE device_id = ? AND user_id = ?", (device_id, user_id)
        ).fetchone()
        challenge = str((request.get_json(silent=True) or {}).get("challenge") or "")
        if not approver:
            return jsonify({"error": "Подтвердить устройство может только уже доверенное устройство", "code": "TRUSTED_DEVICE_REQUIRED"}), 403
        if not target or target["status"] != "pending":
            return jsonify({"error": "Ожидающее устройство не найдено", "code": "PENDING_DEVICE_NOT_FOUND"}), 404
        if device_id == approver_id or not hmac.compare_digest(str(target["approval_challenge"]), challenge):
            return jsonify({"error": "Код подтверждения не совпадает", "code": "APPROVAL_CHALLENGE_MISMATCH"}), 403
        signature = canonical_base64url((request.get_json(silent=True) or {}).get("approval_signature"), 64, 64)
        public_key = canonical_base64url(approver["identity_key"], 32, 32)
        signed = f"takt-e2ee-approve-v1\n{user_id}\n{approver_id}\n{device_id}\n{target['identity_key']}\n{challenge}".encode()
        try:
            if not signature or not public_key:
                raise ValueError("missing proof")
            Ed25519PublicKey.from_public_bytes(public_key[1]).verify(signature[1], signed)
        except (ValueError, InvalidSignature):
            return jsonify({"error": "Нужна подпись доверенного устройства", "code": "DEVICE_PROOF_REQUIRED"}), 403
        now = utc_now()
        approved = connection.execute(
            "UPDATE e2ee_devices SET status = 'active', approved_at = ?, approved_by_device_id = ? WHERE device_id = ? AND user_id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM e2ee_devices trusted WHERE trusted.device_id = ? AND trusted.user_id = ? AND trusted.status = 'active' AND trusted.identity_key = ?)",
            (now, approver_id, device_id, user_id, approver_id, user_id, approver["identity_key"]),
        )
        if not approved.rowcount:
            return jsonify({"error": "Состояние устройств изменилось", "code": "DEVICE_STATE_CHANGED"}), 409
        connection.commit()
        return jsonify({"ok": True, "device_id": device_id, "status": "active", "approved_at": now})

    @app.delete("/api/e2ee/devices/<device_id>")
    @login_required
    @csrf_required
    def api_revoke_e2ee_device(device_id: str) -> Response | tuple[Response, int]:
        user_id, current_id = int(current_user_id()), request_device_id()
        connection = get_db()
        trusted = connection.execute(
            "SELECT 1 FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'", (current_id, user_id)
        ).fetchone()
        if not trusted:
            return jsonify({"error": "Отзыв доступен только доверенному устройству", "code": "TRUSTED_DEVICE_REQUIRED"}), 403
        now = utc_now()
        changed = connection.execute(
            "UPDATE e2ee_devices SET status = 'revoked', revoked_at = ? WHERE device_id = ? AND user_id = ? AND status != 'revoked'",
            (now, device_id, user_id),
        )
        if not changed.rowcount:
            return jsonify({"error": "E2EE-устройство не найдено", "code": "DEVICE_NOT_FOUND"}), 404
        connection.execute("DELETE FROM mls_key_packages WHERE device_id = ? AND claimed_at IS NULL", (device_id,))
        connection.commit()
        return jsonify({"ok": True, "device_id": device_id, "status": "revoked", "revoked_at": now})

    @app.post("/api/e2ee/key-packages/claim")
    @login_required
    @csrf_required
    def api_claim_e2ee_key_packages() -> Response | tuple[Response, int]:
        user_id, requester_id = int(current_user_id()), request_device_id()
        connection = get_db()
        requester = connection.execute(
            "SELECT 1 FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'", (requester_id, user_id)
        ).fetchone()
        if not requester:
            return jsonify({"error": "Сначала активируйте E2EE на этом устройстве", "code": "TRUSTED_DEVICE_REQUIRED"}), 403
        payload = request.get_json(silent=True) or {}
        username = normalize_username(str(payload.get("username") or ""))
        claim_id = str(payload.get("claim_id") or "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", claim_id):
            return jsonify({"error": "Некорректный идентификатор запроса KeyPackage", "code": "INVALID_CLAIM_ID"}), 400
        target_user = connection.execute("SELECT id, username FROM users WHERE username = ?", (username,)).fetchone()
        if not target_user:
            return jsonify({"error": "Пользователь не найден", "code": "USER_NOT_FOUND"}), 404
        if int(target_user["id"]) != user_id:
            shared_chat = connection.execute(
                """
                SELECT 1 FROM chat_members own
                JOIN chat_members peer ON peer.chat_id = own.chat_id
                WHERE own.user_id = ? AND peer.user_id = ? AND own.removed_at IS NULL AND own.trashed_at IS NULL AND peer.removed_at IS NULL AND peer.trashed_at IS NULL LIMIT 1
                """,
                (user_id, int(target_user["id"])),
            ).fetchone()
            if not shared_chat:
                return jsonify({"error": "Сначала создайте общий чат", "code": "SHARED_CHAT_REQUIRED"}), 403
        previous = connection.execute(
            """
            SELECT package.reference, package.key_package, package.expires_at,
                   device.device_id, device.identity_key, device.credential, device.cipher_suite
            FROM mls_key_packages package
            JOIN e2ee_devices device ON device.device_id = package.device_id
            WHERE package.user_id = ? AND package.claimed_by_device_id = ? AND package.claim_id = ?
            ORDER BY package.id
            """,
            (int(target_user["id"]), requester_id, claim_id),
        ).fetchall()
        if previous:
            return jsonify({"user": dict(target_user), "key_packages": [dict(item) for item in previous]})
        devices = connection.execute(
            "SELECT device_id, identity_key, credential, cipher_suite FROM e2ee_devices WHERE user_id = ? AND status = 'active' AND device_id != ? ORDER BY created_at",
            (int(target_user["id"]), requester_id if int(target_user["id"]) == user_id else ""),
        ).fetchall()
        now, claimed = utc_now(), []
        for device in devices:
            package = connection.execute(
                """
                UPDATE mls_key_packages SET claimed_at = ?, claimed_by_device_id = ?, claim_id = ?
                WHERE id = (
                    SELECT id FROM mls_key_packages
                    WHERE device_id = ? AND claimed_at IS NULL AND expires_at > ?
                    ORDER BY id LIMIT 1
                ) AND claimed_at IS NULL
                RETURNING reference, key_package, expires_at
                """,
                (now, requester_id, claim_id, device["device_id"], now),
            ).fetchone()
            if package:
                claimed.append({
                    "device_id": device["device_id"], "identity_key": device["identity_key"],
                    "credential": device["credential"], "cipher_suite": device["cipher_suite"],
                    "reference": package["reference"], "key_package": package["key_package"],
                    "expires_at": package["expires_at"],
                })
        connection.commit()
        if not claimed:
            return jsonify({"error": "Для устройств получателя закончились одноразовые KeyPackage", "code": "KEY_PACKAGES_EXHAUSTED"}), 409
        return jsonify({"user": dict(target_user), "key_packages": claimed})

    def revoke_device_sessions(connection: sqlite3.Connection, user_id: int, device_id: str, *, others: bool) -> int:
        now = utc_now()
        operator = "!=" if others else "="
        args = (user_id, device_id)
        cursor = connection.execute(
            f"UPDATE app_sessions SET revoked_at = ? WHERE user_id = ? AND id {operator} ? AND revoked_at IS NULL",
            (now, *args),
        )
        scope = f"user_id = ? AND device_id {operator} ?"
        connection.execute(f"UPDATE app_session_bindings SET revoked_at = ? WHERE {scope} AND revoked_at IS NULL", (now, *args))
        connection.execute(f"UPDATE e2ee_devices SET status = 'revoked', revoked_at = ? WHERE {scope} AND status != 'revoked'",
                           (now, *args))
        connection.execute(f"DELETE FROM mls_key_packages WHERE {scope} AND claimed_at IS NULL", args)
        connection.execute(f"DELETE FROM native_push_subscriptions WHERE {scope}", args)
        connection.execute(f"DELETE FROM push_subscriptions WHERE {scope}", args)
        return cursor.rowcount

    @app.delete("/api/sessions/others")
    @login_required
    @csrf_required
    def api_revoke_other_sessions() -> Response | tuple[Response, int]:
        connection, user_id = get_db(), int(current_user_id())
        # Resolve the device from the authenticated binding under the same lock as
        # revocation. Concurrent requests from two devices must not sign both out.
        connection.execute("BEGIN IMMEDIATE")
        token_hash = hashlib.sha256(session["csrf_token"].encode()).hexdigest()
        current = connection.execute(
            """SELECT b.device_id FROM app_session_bindings b
               JOIN app_sessions s ON s.id=b.device_id AND s.user_id=b.user_id
               WHERE b.token_hash=? AND b.user_id=? AND b.revoked_at IS NULL AND s.revoked_at IS NULL""",
            (token_hash, user_id),
        ).fetchone()
        if not current:
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        revoked = revoke_device_sessions(connection, user_id, current["device_id"], others=True)
        connection.commit()
        return jsonify({"ok": True, "revoked": revoked})

    @app.delete("/api/sessions/<session_id>")
    @login_required
    @csrf_required
    def api_revoke_session(session_id: str) -> Response | tuple[Response, int]:
        connection, user_id = get_db(), int(current_user_id())
        connection.execute("BEGIN IMMEDIATE")
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401
        if not connection.execute("SELECT 1 FROM app_sessions WHERE id=? AND user_id=?", (session_id, user_id)).fetchone():
            connection.rollback()
            return jsonify({"error": "Сеанс не найден"}), 404
        revoke_device_sessions(connection, user_id, session_id, others=False)
        connection.commit()
        return jsonify({"ok": True})

    @app.get("/api/export")
    @login_required
    def api_export() -> Response:
        user_id, connection = int(current_user_id()), get_db()
        user = connection.execute("SELECT id, username, display_name, avatar, bio, created_at FROM users WHERE id = ?", (user_id,)).fetchone()
        chats = connection.execute("SELECT chats.* FROM chats JOIN chat_members ON chat_members.chat_id = chats.id WHERE chat_members.user_id = ? AND chat_members.removed_at IS NULL AND chat_members.trashed_at IS NULL ORDER BY chats.id", (user_id,)).fetchall()
        messages = connection.execute(message_select("m.deleted_at IS NULL") + " ORDER BY m.id", (user_id,)).fetchall()
        inbox = connection.execute("SELECT * FROM inbox_items WHERE user_id = ? ORDER BY id", (user_id,)).fetchall()
        drafts = connection.execute("SELECT * FROM drafts WHERE user_id = ? ORDER BY updated_at", (user_id,)).fetchall()
        favorites = connection.execute("SELECT * FROM media_favorites WHERE user_id = ? ORDER BY created_at", (user_id,)).fetchall()
        emoji_favorites = connection.execute("SELECT emoji, created_at FROM emoji_favorites WHERE user_id = ? ORDER BY created_at", (user_id,)).fetchall()
        pinned_messages = connection.execute(
            """SELECT pinned.* FROM chat_pinned_messages pinned
               JOIN chat_members membership ON membership.chat_id = pinned.chat_id
               WHERE membership.user_id = ? AND membership.removed_at IS NULL AND membership.trashed_at IS NULL
                 AND pinned.message_id>membership.history_after ORDER BY pinned.chat_id, pinned.pinned_at""",
            (user_id,),
        ).fetchall()
        return jsonify({"exported_at": utc_now(), "user": dict(user), "chats": [dict(row) for row in chats], "messages": [serialize_message(row, user_id) for row in messages], "inbox": [dict(row) for row in inbox], "drafts": [dict(row) for row in drafts], "media_favorites": [dict(row) for row in favorites], "emoji_favorites": [dict(row) for row in emoji_favorites], "pinned_messages": [dict(row) for row in pinned_messages]})

    @app.get("/api/chats/<int:chat_id>/summary")
    @login_required
    def api_chat_summary(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if not require_membership(connection, chat_id, user_id):
            return jsonify({"error": "Диалог не найден"}), 404
        summary = extract_chat_summary(connection, chat_id, user_id)
        return jsonify({"generated_at": utc_now(), **summary})

    def lock_call_write(connection, user_id):
        connection.execute("BEGIN IMMEDIATE")
        # Revocation could have won the writer lock after login_required.
        if session_credentials_revoked(connection, user_id):
            connection.rollback()
            return jsonify({"error": "Этот сеанс завершён", "code": "SESSION_REVOKED"}), 401

    @app.post("/api/chats/<int:chat_id>/calls")
    @login_required
    @csrf_required
    def api_create_call(chat_id: int) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if limited := enforce_request_limit("call-start", str(user_id), 15, 60):
            return limited
        mode = "video" if (request.get_json(silent=True) or {}).get("mode") == "video" else "audio"
        if rejected := lock_call_write(connection, user_id):
            return rejected
        if denied := write_denial(connection, chat_id, user_id):
            return denied
        if readonly := feed_write_response(connection, chat_id):
            return readonly
        if connection.execute(
            "SELECT 1 FROM chats WHERE id = ? AND saved_owner_id = ?", (chat_id, user_id),
        ).fetchone():
            return jsonify({"error": "В Избранном звонки недоступны"}), 409
        if blocked := blocked_response(connection, chat_id, user_id):
            return blocked
        count = connection.execute("""
            SELECT COUNT(*) FROM chat_members m JOIN chats c ON m.chat_id=c.id
            WHERE c.id=? AND c.kind='direct' AND m.removed_at IS NULL AND m.trashed_at IS NULL AND m.role!='restricted'
        """, (chat_id,)).fetchone()[0]
        if count != 2:
            return jsonify({"error": "В beta звонки доступны в личных чатах"}), 409
        call_id, now = str(uuid.uuid4()), utc_now()
        end_open_calls(connection, chat_id, now)
        connection.execute("INSERT INTO calls (id, chat_id, initiator_id, mode, status, created_at) VALUES (?, ?, ?, ?, 'ringing', ?)", (call_id, chat_id, user_id, mode, now))
        if fcm_configured(app.config):
            takt_calls.enqueue_alerts(connection, call_id, quiet_hours_active)
        emit_chat_event(connection, chat_id, "call", {"call_id": call_id, "status": "ringing", "mode": mode, "initiator_id": user_id}, user_id)
        connection.commit()
        start_call_alerts(app.config, wake=True)
        return jsonify({"call": {"id": call_id, "chat_id": chat_id, "initiator_id": user_id, "mode": mode, "status": "ringing", "created_at": now, "ring_timeout": takt_calls.RING_SECONDS, "ice_routes": True}}), 201

    def call_for_user(connection: sqlite3.Connection, call_id: str, user_id: int) -> sqlite3.Row | None:
        return connection.execute(
            """
            SELECT calls.*, users.display_name AS initiator_name FROM calls
            JOIN users ON users.id = calls.initiator_id
            JOIN chats direct ON direct.id=calls.chat_id AND direct.kind='direct'
            JOIN chat_members ON chat_members.chat_id = calls.chat_id AND chat_members.user_id = ?
            WHERE calls.id = ? AND chat_members.role!='restricted' AND chat_members.removed_at IS NULL AND chat_members.trashed_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM user_blocks b JOIN chat_members peer ON peer.chat_id = calls.chat_id
                JOIN chats scope ON scope.id = calls.chat_id AND scope.kind = 'direct'
                WHERE (b.blocker_id = chat_members.user_id AND b.blocked_id = peer.user_id)
                   OR (b.blocked_id = chat_members.user_id AND b.blocker_id = peer.user_id))
            """, (user_id, call_id),
        ).fetchone()

    @app.get("/api/calls/<call_id>/ice")
    @login_required
    def api_call_ice(call_id: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        expire_calls(connection, user_id, call_id)
        if limited := enforce_request_limit("call-ice", str(user_id), 30, 60):
            return limited
        call = call_for_user(connection, call_id, user_id)
        if not call:
            return jsonify({"error": "Звонок не найден"}), 404
        if call["status"] not in {"ringing", "active"}:
            return jsonify({"error": "Звонок уже завершён"}), 409
        if takt_calls.answered_elsewhere(connection, call_id, takt_calls.receiver_key(call, user_id, session_binding()[0])):
            return jsonify({"error": "На звонок уже ответили на другом устройстве"}), 410
        response = jsonify(takt_calls.routes(app.config))
        response.headers["Cache-Control"] = "no-store, private"
        return response

    @app.get("/api/calls/<call_id>")
    @login_required
    def api_call(call_id: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        expire_calls(connection, user_id, call_id)
        call = call_for_user(connection, call_id, user_id)
        return jsonify({"call": dict(call) | {"ring_timeout": takt_calls.RING_SECONDS, "ice_routes": True}}) if call else (jsonify({"error": "Звонок не найден"}), 404)

    @app.patch("/api/calls/<call_id>")
    @login_required
    @csrf_required
    def api_update_call(call_id: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        expire_calls(connection, user_id, call_id)
        if rejected := lock_call_write(connection, user_id):
            return rejected
        call = call_for_user(connection, call_id, user_id)
        if not call:
            return jsonify({"error": "Звонок не найден"}), 404
        status = str((request.get_json(silent=True) or {}).get("status", ""))
        if status not in {"active", "declined", "ended"}:
            return jsonify({"error": "Неизвестный статус звонка"}), 400
        if status in {"declined", "active"} and user_id == int(call["initiator_id"]):
            return jsonify({"error": "Ответить на звонок может только собеседник"}), 409
        receiver = takt_calls.receiver_key(call, user_id, session_binding()[0])
        if takt_calls.answered_elsewhere(connection, call_id, receiver):
            return jsonify({"error": "На звонок уже ответили на другом устройстве"}), 409
        if status == call["status"]:
            return jsonify({"ok": True, "status": status})
        if status == "declined" and call["status"] == "active":
            return jsonify({"error": "На звонок уже ответили", "status": "active"}), 409
        if status == "active" and call["status"] == "ringing":
            # Legacy devices acknowledge first, then send the SDP.
            takt_calls.select_receiver(connection, call_id, receiver)
        ended_at = utc_now() if status in {"declined", "ended"} else None
        updated = connection.execute("""UPDATE calls SET status = ?, ended_at = ?, answered_at = COALESCE(answered_at, ?)
            WHERE id = ? AND status IN ('ringing', 'active')""", (status, ended_at, utc_now() if status == 'active' else None, call_id))
        if not updated.rowcount:
            terminal = connection.execute("SELECT status FROM calls WHERE id = ?", (call_id,)).fetchone()["status"]
            if status == "active":
                return jsonify({"error": "Звонок уже завершён", "status": terminal}), 409
            return jsonify({"ok": True, "status": terminal})
        if call["status"] == "ringing" and status in {"declined", "ended"}:
            takt_calls.missed(connection, call, ended_at or utc_now(), prefix=CALL_EVENT_PREFIX, notify=notify_chat_members)
        if ended_at:
            connection.execute("DELETE FROM call_signals WHERE call_id=?", (call_id,))
        emit_chat_event(connection, int(call["chat_id"]), "call", {"call_id": call_id, "status": status}, user_id)
        connection.commit()
        if call["status"] == "ringing":
            start_call_alerts(app.config, wake=True)
        return jsonify({"ok": True, "status": status})

    @app.route("/api/calls/<call_id>/signals", methods=["GET", "POST"])
    @login_required
    def api_call_signals(call_id: str) -> Response | tuple[Response, int]:
        user_id, connection = int(current_user_id()), get_db()
        if request.method == "POST":
            expected, received = str(session.get("csrf_token", "")), request.headers.get("X-CSRF-Token", "")
            if not expected or not hmac.compare_digest(expected, received):
                return jsonify({"error": "Сеанс устарел. Обновите страницу", "code": "CSRF"}), 403
        expire_calls(connection, user_id, call_id)
        if request.method == "POST":
            if rejected := lock_call_write(connection, user_id):
                return rejected
        call = call_for_user(connection, call_id, user_id)
        if not call:
            return jsonify({"error": "Звонок не найден"}), 404
        receiver = takt_calls.receiver_key(call, user_id, session_binding()[0])
        if takt_calls.answered_elsewhere(connection, call_id, receiver):
            # Older WebRTC clients already stop local capture on HTTP 410.
            return jsonify({"error": "На звонок уже ответили на другом устройстве"}), 410
        if request.method == "GET":
            after = max(0, request.args.get("after", default=0, type=int) or 0)
            rows = connection.execute("""SELECT id, sender_id, payload, created_at FROM call_signals
                WHERE call_id=? AND id>? AND sender_id!=?
                  AND (receiver IS NULL OR receiver=(SELECT receiver FROM call_receivers WHERE call_id=?))
                ORDER BY id LIMIT 100""", (call_id, after, user_id, call_id)).fetchall()
            return jsonify({"signals": [dict(row) | {"payload": json.loads(row["payload"])} for row in rows]})
        if call["status"] in {"ended", "declined"}:
            return jsonify({"error": "Звонок уже завершён"}), 409
        payload = request.get_json(silent=True) or {}
        if not isinstance(payload, dict) or payload.get("type") not in ("offer","answer","candidate","restart"):
            return jsonify({"error":"Неизвестный сигнал"}), 400
        if payload["type"] in ("offer","answer","restart"):
            outgoing = user_id == int(call["initiator_id"])
            if outgoing != (payload["type"] == "offer"):
                return jsonify({"error":"Неожиданное направление сигнала"}), 409
        if connection.execute(
            "SELECT 1 FROM call_signals WHERE call_id=? LIMIT 1 OFFSET 1023", (call_id,),
        ).fetchone():
            return jsonify({"error": "Лимит сигналов для звонка исчерпан"}), 429
        serialized = json.dumps(payload, ensure_ascii=False)
        if len(serialized) > 24000:
            return jsonify({"error": "Сигнал слишком большой"}), 413
        accepted = payload["type"] == "answer" and call["status"] == "ringing"
        now = utc_now()
        if accepted:
            description = payload.get("description")
            if not isinstance(description, dict) or description.get("type", "answer") != "answer" or not (
                    isinstance(description.get("sdp"), str) and description["sdp"].strip()):
                return jsonify({"error": "Некорректный ответ на звонок"}), 400
            # First answer and its ownership commit together. A lost PATCH
            # cannot let another device replace or end the accepted peer.
            takt_calls.select_receiver(connection, call_id, receiver)
            connection.execute("UPDATE calls SET status='active',answered_at=? WHERE id=?", (now, call_id))
        pending_receiver = receiver if call["status"] == "ringing" and not accepted else None
        cursor = connection.execute("""INSERT INTO call_signals (call_id, sender_id, payload, created_at, receiver)
            VALUES (?, ?, ?, ?, ?)""", (call_id, user_id, serialized, now, pending_receiver))
        event = {"call_id": call_id, "signal_id": int(cursor.lastrowid)}
        if accepted:
            event["status"] = "active"
        emit_chat_event(connection, int(call["chat_id"]), "call", event, user_id)
        connection.commit()
        if accepted:
            start_call_alerts(app.config, wake=True)
        return jsonify({"id": int(cursor.lastrowid)}), 201

    register_search_routes(
        app, login_required=login_required, current_user_id=current_user_id, get_db=get_db,
        chat_for_user=lambda *args: chat_for_user(*args),
    )

    @app.errorhandler(413)
    def too_large(_: Exception) -> tuple[Response, int]:
        return jsonify({"error": "Файл больше 100 МБ"}), 413

    @app.before_request
    def start_push_background_work() -> None:
        start_push_queue(app.config)
        start_call_alerts(app.config)

    @app.before_request
    def start_password_monitor() -> None:
        takt_breach.start_poller(app, get_db)

    @app.before_request
    def start_feed_background_work() -> None:
        def updated(connection, chat_id, message_id):
            emit_chat_event(connection, chat_id, "chat", {"action": "message-edited", "message_id": message_id, "attachments_updated": True})
        takt_feeds.start_poller(app, get_db, notify_chat_members, notify_update=updated)

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host=str(app.config["BIND_HOST"]), port=int(os.getenv("PORT", "6768")), debug=False)
