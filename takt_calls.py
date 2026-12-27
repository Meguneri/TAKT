"""Call lifecycle and short-lived TURN REST credentials for Takt participants."""
import base64
import hashlib
import hmac
import ipaddress
import re
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta

import takt_push_queue as queue

RING_SECONDS = 60
CREDENTIAL_SECONDS = 3600
DEFAULT_STUN = "stun:stun.l.google.com:19302"
_URL = re.compile(
    r"(stun|stuns|turn|turns):([a-zA-Z0-9.-]{1,253}|\[[\da-fA-F:]+\])"
    r"(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?", re.ASCII
)
_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


def ensure_schema(connection):
    """A call has its own deadline and must never wait behind message retries."""
    # Keep session identifiers out of calls.* (included in public history).
    # Intermediate ICE may arrive before the browser posts its SDP answer.
    if "receiver" not in {row[1] for row in connection.execute("PRAGMA table_info(call_signals)")}:
        connection.execute("ALTER TABLE call_signals ADD COLUMN receiver TEXT")
    connection.execute("""CREATE TABLE IF NOT EXISTS call_receivers (
        call_id TEXT PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE,
        receiver TEXT NOT NULL
    )""")
    connection.execute("""CREATE TRIGGER IF NOT EXISTS trg_forget_call_receiver
        AFTER UPDATE OF status ON calls WHEN NEW.status IN ('ended','declined')
        BEGIN DELETE FROM call_receivers WHERE call_id=NEW.id; END""")
    if "call_alerts" not in {row[1] for row in connection.execute("PRAGMA table_info(native_push_subscriptions)")}:
        connection.execute("ALTER TABLE native_push_subscriptions ADD COLUMN call_alerts INTEGER NOT NULL DEFAULT 0")
    connection.execute("""CREATE TABLE IF NOT EXISTS call_push_deliveries (
        id INTEGER PRIMARY KEY,
        call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
        subscription_id INTEGER NOT NULL REFERENCES native_push_subscriptions(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        alert_id TEXT NOT NULL UNIQUE,
        cancelled INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'leased', 'sent', 'skipped', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at REAL NOT NULL,
        expires_at REAL NOT NULL,
        lease_until REAL NOT NULL DEFAULT 0,
        lease_token TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        UNIQUE(call_id, subscription_id)
    )""")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_call_push_expiry ON call_push_deliveries(expires_at)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_call_push_device ON call_push_deliveries(subscription_id)")
    # Invalidate any in-flight lease before the caller commits the new state.
    # A worker returning late cannot acknowledge or retry over the cancellation.
    connection.execute("""CREATE TRIGGER IF NOT EXISTS trg_stop_call_alerts
        AFTER UPDATE OF status ON calls WHEN OLD.status='ringing' AND NEW.status!='ringing'
        BEGIN
            DELETE FROM call_push_deliveries WHERE call_id=NEW.id AND (attempts=0 OR status='skipped');
            UPDATE call_push_deliveries SET cancelled=1, status='pending', attempts=0,
                available_at=0, lease_until=0, lease_token=NULL, last_error='' WHERE call_id=NEW.id;
        END""")
    connection.execute("""CREATE TRIGGER IF NOT EXISTS trg_revoke_call_alerts
        AFTER UPDATE OF user_id,device_id,call_alerts ON native_push_subscriptions
        WHEN OLD.user_id!=NEW.user_id OR OLD.device_id!=NEW.device_id OR NEW.call_alerts!=1
        BEGIN
            DELETE FROM call_push_deliveries WHERE subscription_id=OLD.id;
        END""")


def receiver_key(call, user_id, session_hash):
    """An authenticated browser session can reconnect without any new headers."""
    if int(call["initiator_id"]) == user_id:
        return None
    return hashlib.sha256((call["id"] + ":" + session_hash).encode()).hexdigest()


def answered_elsewhere(connection, call_id, receiver):
    return receiver is not None and connection.execute(
        "SELECT 1 FROM call_receivers WHERE call_id=? AND receiver!=?", (call_id, receiver)
    ).fetchone() is not None


def select_receiver(connection, call_id, receiver):
    """Called under BEGIN IMMEDIATE with the transition from ringing to active."""
    connection.execute("INSERT INTO call_receivers(call_id,receiver) VALUES (?,?)", (call_id,receiver))
    connection.execute("DELETE FROM call_signals WHERE call_id=? AND receiver!=?", (call_id,receiver))


def _ring_targets(connection, call_id, quiet_hours_active, subscription_id=None):
    cutoff = (datetime.now(UTC) - timedelta(seconds=RING_SECONDS)).isoformat()
    rows = connection.execute("""
        SELECT ps.id,ps.device_id,ps.user_id,ps.token,c.created_at,
               COALESCE(s.quiet_enabled,0) AS quiet_enabled, s.quiet_start, s.quiet_end, s.timezone
        FROM calls c JOIN chats chat ON chat.id=c.chat_id AND chat.kind='direct'
        JOIN chat_members caller ON caller.chat_id=c.chat_id AND caller.user_id=c.initiator_id
            AND caller.removed_at IS NULL AND caller.trashed_at IS NULL AND caller.role!='restricted'
        JOIN chat_members peer ON peer.chat_id=c.chat_id AND peer.user_id!=c.initiator_id
            AND peer.removed_at IS NULL AND peer.trashed_at IS NULL AND peer.role!='restricted'
        JOIN native_push_subscriptions ps ON ps.user_id=peer.user_id AND ps.platform='android' AND ps.call_alerts=1
        LEFT JOIN notification_settings s ON s.user_id=peer.user_id
        LEFT JOIN chat_notification_settings p ON p.user_id=peer.user_id AND p.chat_id=c.chat_id
        WHERE c.id=? AND c.status='ringing' AND c.created_at>? AND (? IS NULL OR ps.id=?)
            AND COALESCE(p.mode,'all')='all'
            AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
                (b.blocker_id=peer.user_id AND b.blocked_id=c.initiator_id)
                OR (b.blocker_id=c.initiator_id AND b.blocked_id=peer.user_id))
    """, (call_id, cutoff, subscription_id, subscription_id))
    return (row for row in rows if not quiet_hours_active(row))


def enqueue_alerts(connection, call_id, quiet_hours_active):
    for row in _ring_targets(connection, call_id, quiet_hours_active):
        expiry = datetime.fromisoformat(row["created_at"]).timestamp() + RING_SECONDS
        connection.execute("""INSERT OR IGNORE INTO call_push_deliveries
            (call_id,subscription_id,user_id,device_id,alert_id,available_at,expires_at)
            VALUES (?,?,?,?,?,?,?)""", (call_id, row["id"], row["user_id"], row["device_id"],
                                       secrets.token_hex(16), time.time(), expiry))


def _recipient(connection, alert, quiet_hours_active):
    if alert["cancelled"]:
        # Dismiss a previously displayed notification even after mute or block.
        return connection.execute("""SELECT token FROM native_push_subscriptions WHERE id=? AND user_id=?
            AND device_id=? AND platform='android' AND call_alerts=1""",
            (alert["subscription_id"], alert["user_id"], alert["device_id"])).fetchone()
    return next((row for row in _ring_targets(connection, alert["call_id"], quiet_hours_active, alert["subscription_id"])
                 if row["user_id"] == alert["user_id"] and row["device_id"] == alert["device_id"]), None)


def confirm_alert(connection, alert_id, device_id, quiet_hours_active):
    """Only the intended device can resolve the opaque FCM wakeup while still eligible."""
    row = connection.execute("""SELECT * FROM call_push_deliveries WHERE alert_id=? AND device_id=?
        AND cancelled=0 AND attempts>0 AND expires_at>? AND status NOT IN ('failed','skipped')""",
        (alert_id, device_id, time.time())).fetchone()
    if row and _recipient(connection, row, quiet_hours_active):
        return {"call_id": row["call_id"], "user_id": row["user_id"], "expires_at_ms": int(row["expires_at"] * 1000)}
    return None


def deliver_alert(config, job, *, send, quiet_hours_active):
    with closing(queue.connect(config["DATABASE"])) as db:
        db.execute("BEGIN")
        current = db.execute("""SELECT * FROM call_push_deliveries WHERE id=? AND status='leased'
            AND lease_token=? AND expires_at>?""", (job["id"], job["lease_token"], time.time())).fetchone()
        target = current and _recipient(db, current, quiet_hours_active)
    if not target:
        return queue.Outcome("skipped", "ineligible")
    remaining = job["expires_at"] - time.time()
    if remaining <= 0:
        return queue.Outcome("skipped", "expired")
    payload = {"type": "call_cancel" if job["cancelled"] else "call_ring", "user_id": job["user_id"],
               "alert_id": job["alert_id"], "expires_at_ms": int(job["expires_at"] * 1000)}
    try:
        send(dict(config) | {"PUSH_TTL_SECONDS": int(remaining)}, target["token"], payload)
        return queue.Outcome("sent")
    except Exception as error:
        outcome = queue.provider_failure(error, "native")
        if outcome.reason == "expired":
            with closing(queue.connect(config["DATABASE"])) as db:
                db.execute("""DELETE FROM native_push_subscriptions WHERE id=? AND user_id=? AND device_id=? AND token=?
                    AND EXISTS (SELECT 1 FROM call_push_deliveries WHERE alert_id=? AND lease_token=?)""",
                    (job["subscription_id"], job["user_id"], job["device_id"], target["token"],
                     job["alert_id"], job["lease_token"]))
                db.commit()
        return outcome


def valid_url(value, protocols):
    match = _URL.fullmatch(value)
    if not match:
        return False
    scheme, host, port, transport = match.groups()
    if scheme not in protocols or port and not 1 <= int(port) <= 65535:
        return False
    if transport and (scheme.startswith("stun") or (scheme == "turns" and transport != "tcp")):
        return False
    if host.startswith("["):
        try:
            ipaddress.IPv6Address(host[1:-1])
        except ValueError:
            return False
    elif not all(_LABEL.fullmatch(label) for label in host.split(".")):
        return False
    return True


def _urls(raw, protocols):
    values = list(dict.fromkeys(value.strip() for value in raw.split(",") if value.strip()))
    if len(values) > 8 or not all(valid_url(value, protocols) for value in values):
        return []
    return values


def routes(config):
    """No permanent TURN password, account identifier or call id reaches a peer."""
    stun = _urls(config.get("STUN_URLS", DEFAULT_STUN), ("stun", "stuns"))
    turn = _urls(config.get("TURN_URLS", ""), ("turn", "turns"))
    result = {"ice_servers": [{"urls": stun}] if stun else [], "expires_at": None}
    secret = config.get("TURN_SECRET", "").encode("utf-8")
    if turn and 32 <= len(secret) <= 1024:
        expiry = int(time.time()) + CREDENTIAL_SECONDS
        username = f"{expiry}:{secrets.token_urlsafe(12)}"
        # coturn use-auth-secret TURN REST, HMAC-SHA1 as required by that protocol.
        credential = base64.b64encode(hmac.new(secret, username.encode("ascii"), hashlib.sha1).digest()).decode("ascii")
        result["ice_servers"].append({"urls": turn, "username": username, "credential": credential})
        result["expires_at"] = expiry
    return result


def missed(connection, call, timestamp, *, prefix, notify):
    chat, caller = int(call["chat_id"]), int(call["initiator_id"])
    body = f"{prefix}missed:{call['mode']}"
    row = connection.execute("""
        INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, client_id, created_at)
        VALUES (?, ?, ?, 'system', ?, ?)
    """, (chat, caller, body, f"call-{call['id']}", timestamp))
    if row.rowcount:
        notify(connection, chat, int(row.lastrowid), caller, timestamp)


def expire(connection: sqlite3.Connection, user_id, *, prefix, notify, emit, call_id=None):
    """Expire abandoned calls only for a participant. Do not synthesize old history."""
    now = datetime.now(UTC)
    threshold = (now - timedelta(seconds=RING_SECONDS)).isoformat()
    recent = (now - timedelta(minutes=10)).isoformat()
    check = "AND c.id = ?" if call_id is not None else ""
    params = (user_id, threshold, call_id) if call_id is not None else (user_id, threshold)
    rows = connection.execute(f"""
        SELECT c.id,c.chat_id,c.initiator_id,c.mode,c.created_at
        FROM calls c JOIN chat_members cm ON cm.chat_id=c.chat_id
        JOIN chats chat ON chat.id=c.chat_id AND chat.kind='direct'
        WHERE cm.user_id=? AND cm.removed_at IS NULL AND cm.trashed_at IS NULL
          AND c.status='ringing' AND c.created_at<=? {check}
        ORDER BY c.created_at DESC LIMIT 20
    """, params).fetchall()
    if not rows:
        return 0
    changed = 0
    stamp = now.isoformat(timespec="seconds")
    for row in rows:
        if not connection.execute("""
            UPDATE calls SET status='ended',ended_at=?
            WHERE id=? AND status='ringing' AND created_at<=?
        """, (stamp, row["id"], threshold)).rowcount:
            continue
        changed += 1
        connection.execute("DELETE FROM call_signals WHERE call_id=?", (row["id"],))
        if row["created_at"] >= recent:
            blocked = connection.execute("""
                SELECT 1 FROM chat_members a JOIN chat_members b ON a.chat_id=b.chat_id
                JOIN user_blocks u ON u.blocker_id=a.user_id AND u.blocked_id=b.user_id
                WHERE a.chat_id=? LIMIT 1
            """, (row["chat_id"],)).fetchone()
            if not blocked:
                missed(connection, row, stamp, prefix=prefix, notify=notify)
                emit(connection, row["chat_id"], "call", {"call_id": row["id"], "status":"ended"})
    return changed
