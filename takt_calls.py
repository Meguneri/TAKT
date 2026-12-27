"""Call lifecycle and short-lived TURN REST credentials for Takt participants."""
import base64
import hashlib
import hmac
import ipaddress
import re
import secrets
import sqlite3
import time
from datetime import UTC, datetime, timedelta

RING_SECONDS = 60
CREDENTIAL_SECONDS = 3600
DEFAULT_STUN = "stun:stun.l.google.com:19302"
_URL = re.compile(
    r"(stun|stuns|turn|turns):([a-zA-Z0-9.-]{1,253}|\[[\da-fA-F:]+\])"
    r"(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?", re.ASCII
)
_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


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
