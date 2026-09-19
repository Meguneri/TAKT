"""Add synthetic overnight messages only to an explicitly isolated audit database."""
from datetime import UTC, datetime
import argparse
import json
import os
from pathlib import Path
import sys

parser = argparse.ArgumentParser()
parser.add_argument("--count", type=int, default=100)
parser.add_argument("--prefix", default="Initial sync fixture")
args = parser.parse_args()
if not 0 <= args.count <= 5000 or not 1 <= len(args.prefix) <= 120:
    raise SystemExit("Invalid isolated fixture size or prefix")
fixture = Path(os.environ["TAKT_AUDIT_FIXTURE"]).resolve()
database = Path(os.environ.get("TAKT_DATABASE", "")).resolve()
if (database != fixture / "audit.sqlite3" or os.environ.get("TAKT_DEMO_MODE") != "1"
        or os.environ.get("TAKT_PRODUCTION") != "0"):
    raise SystemExit("Refusing to seed outside the isolated, non-production demo audit")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app, get_db, notify_chat_members

if Path(app.config["DATABASE"]).resolve() != database:
    raise SystemExit("The configured application database differs from the audit database")
with app.app_context():
    connection = get_db()
    sender = connection.execute("SELECT id FROM users WHERE username = 'alexey'").fetchone()
    if not sender or not connection.execute(
        "SELECT 1 FROM chat_members WHERE chat_id = 1 AND user_id = ?", (sender["id"],)
    ).fetchone():
        raise SystemExit("The synthetic demo conversation is unavailable")
    created = datetime.now(UTC).isoformat(timespec="microseconds")
    message_ids = []
    for index in range(args.count):
        body = f"{args.prefix} {index + 1}/{args.count}"
        message_id = int(connection.execute(
            "INSERT INTO messages(chat_id,sender_id,body,kind,client_id,created_at) VALUES(?,?,?,?,?,?)",
            (1, int(sender["id"]), body, "text", f"sync-fixture-{created}-{index}", created),
        ).lastrowid)
        notify_chat_members(connection, 1, message_id, int(sender["id"]), created)
        message_ids.append(message_id)
    connection.commit()
    print(json.dumps({"count": len(message_ids), "senderId": int(sender["id"]),
                      "firstMessageId": message_ids[0] if message_ids else None,
                      "lastMessageId": message_ids[-1] if message_ids else None,
                      "latestBody": body if message_ids else ""}))
