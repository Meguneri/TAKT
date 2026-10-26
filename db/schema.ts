export const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL,
    password_hash TEXT,
    platform_user_id TEXT UNIQUE,
    bio TEXT NOT NULL DEFAULT '',
    last_seen TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    avatar TEXT NOT NULL,
    accent TEXT NOT NULL DEFAULT 'blue',
    muted INTEGER NOT NULL DEFAULT 0,
    feed_key TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_feed_key ON chats(feed_key) WHERE feed_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS feed_poll_state (
    feed_key TEXT PRIMARY KEY,
    next_poll_at INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    etag TEXT,
    last_modified TEXT,
    last_success_at TEXT,
    last_error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS feed_items (
    feed_key TEXT NOT NULL,
    item_key TEXT NOT NULL,
    source_url TEXT NOT NULL,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    published_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (feed_key, item_key),
    UNIQUE (feed_key, source_url)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT,
    trashed_at TEXT,
    removed_at TEXT,
    PRIMARY KEY (chat_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id != blocked_id)
  )`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    uploader_id INTEGER NOT NULL REFERENCES users(id),
    storage_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'voice')),
    client_id TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS profile_avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS profile_avatar_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL CHECK (action IN ('uploaded', 'deleted')),
    content_type TEXT,
    size INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_profile_avatar_events_user_created
    ON profile_avatar_events(user_id, created_at, id)`,
  `CREATE TABLE IF NOT EXISTS messages (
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
  )`,
  `CREATE TABLE IF NOT EXISTS message_fanout_pending (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_message_fanout_pending
    AFTER INSERT ON messages
    BEGIN
      INSERT INTO message_fanout_pending(message_id, created_at) VALUES (NEW.id, NEW.created_at);
    END`,
  `CREATE TABLE IF NOT EXISTS message_attachments (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (message_id, attachment_id)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_pinned_messages (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    pinned_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id)
  )`,
  `CREATE TABLE IF NOT EXISTS message_reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  )`,
  `CREATE TABLE IF NOT EXISTS drafts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    reply_quote TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_invites (
    token TEXT PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    use_count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS abuse_reports (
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
  )`,
  `CREATE TABLE IF NOT EXISTS app_sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    public_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS e2ee_devices (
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
  )`,
  `CREATE TABLE IF NOT EXISTS mls_key_packages (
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
  )`,
  `CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    initiator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('audio', 'video')),
    status TEXT NOT NULL CHECK (status IN ('ringing', 'active', 'declined', 'ended')),
    created_at TEXT NOT NULL,
    ended_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS call_signals (
    id INTEGER PRIMARY KEY,
    call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_favorites (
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
  )`,
  `CREATE TABLE IF NOT EXISTS emoji_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, emoji)
  )`,
  `CREATE TABLE IF NOT EXISTS realtime_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'chat', 'read', 'typing', 'presence', 'call')),
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_typing_state (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS notification_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    quiet_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start TEXT NOT NULL DEFAULT '22:00',
    quiet_end TEXT NOT NULL DEFAULT '08:00',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_notification_settings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'all' CHECK (mode IN ('all', 'mentions', 'muted')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
  )`,
  `CREATE TABLE IF NOT EXISTS inbox_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'reply',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'later', 'done')),
    remind_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_read_state (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, chat_id)
  )`,
  `CREATE TABLE IF NOT EXISTS api_rate_limits (
    scope TEXT NOT NULL,
    subject_hash TEXT NOT NULL,
    bucket_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope, subject_hash, bucket_start)
  )`,
  `CREATE TABLE IF NOT EXISTS operational_metrics (
    bucket_start INTEGER NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'realtime_reconnect', 'upload_error', 'push_failure', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms')),
    dimension TEXT NOT NULL DEFAULT 'none',
    sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
    value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
    PRIMARY KEY (bucket_start, metric, dimension)
  )`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client ON messages(sender_id, client_id) WHERE client_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_reactions_message ON message_reactions(message_id)`,
  `CREATE INDEX IF NOT EXISTS idx_drafts_user_updated ON drafts(user_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_invites_chat ON chat_invites(chat_id, expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_abuse_reports_chat_status ON abuse_reports(chat_id, status, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_abuse_reports_open_message ON abuse_reports(reporter_id, message_id) WHERE message_id IS NOT NULL AND status = 'open'`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_seen ON app_sessions(user_id, last_seen)`,
  `CREATE INDEX IF NOT EXISTS idx_calls_chat_created ON calls(chat_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_call_signals_call_id ON call_signals(call_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_media_favorites_user_created ON media_favorites(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_events_user_cursor ON realtime_events(user_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_events_created ON realtime_events(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_typing_expiry ON chat_typing_state(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id, last_used_at)`,
  `CREATE INDEX IF NOT EXISTS idx_e2ee_devices_user_status ON e2ee_devices(user_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_mls_key_packages_available ON mls_key_packages(device_id, claimed_at, expires_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_mls_key_package_claim
   ON mls_key_packages(claimed_by_device_id, claim_id, device_id)
   WHERE claim_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_chat_notification_settings_chat ON chat_notification_settings(chat_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_members_user_visibility ON chat_members(user_id, removed_at, trashed_at, chat_id)`,
  `CREATE INDEX IF NOT EXISTS idx_inbox_user_status ON inbox_items(user_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_one_active_chat ON inbox_items(user_id, chat_id) WHERE status = 'active'`,
  `CREATE INDEX IF NOT EXISTS idx_users_search ON users(username, display_name)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_chat ON attachments(chat_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment ON message_attachments(attachment_id, message_id)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_recent ON chat_pinned_messages(chat_id, pinned_at DESC, message_id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id, blocker_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_uploader_client ON attachments(uploader_id, client_id) WHERE client_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_api_rate_limits_bucket ON api_rate_limits(bucket_start)`,
  `CREATE INDEX IF NOT EXISTS idx_operational_metrics_metric_bucket ON operational_metrics(metric, bucket_start)`,
  `-- Atomic limits also cover concurrent requests and legacy rows.
CREATE TRIGGER IF NOT EXISTS trg_mls_retained_quota BEFORE INSERT ON mls_key_packages
WHEN NOT EXISTS (SELECT 1 FROM mls_key_packages WHERE reference = NEW.reference)
AND ((SELECT COUNT(*) FROM mls_key_packages WHERE user_id = NEW.user_id) >= 500
  OR (SELECT COUNT(*) FROM mls_key_packages WHERE device_id = NEW.device_id) >= 100)
BEGIN SELECT RAISE(ABORT, 'KEY_PACKAGE_QUOTA');END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_push_retained_quota BEFORE INSERT ON push_subscriptions
WHEN NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = NEW.endpoint AND user_id = NEW.user_id)
AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT');END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_push_transfer_quota BEFORE UPDATE OF user_id ON push_subscriptions
WHEN NEW.user_id != OLD.user_id AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = NEW.user_id) >= 32
BEGIN SELECT RAISE(ABORT, 'PUSH_SUBSCRIPTION_LIMIT');END;`,
  `CREATE TABLE IF NOT EXISTS realtime_poll_leases (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_poll_leases_user ON realtime_poll_leases(user_id, expires_at);`,
  `CREATE TABLE IF NOT EXISTS attachment_storage_reservations (
    storage_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size INTEGER NOT NULL CHECK(size >= 0), created_at TEXT NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS idx_attachment_storage_reservations_user ON attachment_storage_reservations(user_id);`,
  `INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at)
SELECT storage_key, uploader_id, size, created_at FROM attachments;`,
  `CREATE TRIGGER IF NOT EXISTS trg_attachment_storage_quota BEFORE INSERT ON attachment_storage_reservations
WHEN NOT EXISTS (SELECT 1 FROM attachment_storage_reservations WHERE storage_key = NEW.storage_key)
AND ((SELECT COUNT(*) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) >= 10000
 OR (SELECT COALESCE(SUM(size), 0) FROM attachment_storage_reservations WHERE user_id = NEW.user_id) + NEW.size > 10737418240)
BEGIN SELECT RAISE(ABORT, 'STORAGE_QUOTA'); END;
`,
] as const;
