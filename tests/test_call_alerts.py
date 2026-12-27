"""Android wakeups use synthetic registrations, isolated SQLite and no network."""
from contextlib import closing
from datetime import UTC, datetime, timedelta
import sqlite3
import threading
import time
from types import SimpleNamespace

import pytest

import app as server
import takt_calls
import takt_push_queue as queue
from test_app import auth_headers, demo_login, make_test_app

DEVICE = "android-phone-0123456789"
TOKEN = "fcm:synthetic-" + "A" * 64
CHECK = "/api/push/native/call-alert"


@pytest.fixture
def phones(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "fcm_configured", lambda _: True)
    app = make_test_app(tmp_path)
    caller, peer = app.test_client(), app.test_client()
    a = auth_headers(demo_login(caller, DEVICE + "caller"))

    def login(client, device):
        headers = {"X-Takt-Device-Id": device}
        response = client.post("/api/auth/login", headers=headers, json={"username": "anton", "password": "demo12345"})
        return auth_headers(response.json["csrf_token"]) | headers

    b = login(peer, DEVICE)
    sent = []

    def register(client=peer, headers=b, token=TOKEN, capability=True):
        if client is peer and headers["X-Takt-Device-Id"] != DEVICE:
            client = app.test_client()
            headers = login(client, headers["X-Takt-Device-Id"])
        body = {"token": token, "read_sync": True}
        if capability is not None:
            body["call_alerts"] = capability
        response = client.put("/api/push/native", json=body, headers=headers)
        assert response.status_code == 200
        assert response.json["device_id"] == (DEVICE + "caller" if client is caller else headers["X-Takt-Device-Id"])
        return response.json["registration_key"]

    def ring():
        result = caller.post("/api/chats/1/calls", json={"mode": "video"}, headers=a)
        assert result.status_code == 201
        return result.json["call"]["id"]

    def check(job, device=DEVICE):
        return app.test_client().post(CHECK, json={"device_id": device, "alert_id": job["alert_id"]})

    def send(config, token, payload):
        sent.append((token, payload, config["PUSH_TTL_SECONDS"]))

    def deliver(job, provider=send):
        return takt_calls.deliver_alert(app.config, job, send=provider, quiet_hours_active=server.quiet_hours_active)

    monkeypatch.setattr(server, "send_fcm_push", send)
    db = app.config["DATABASE"]
    return SimpleNamespace(app=app, caller=caller, peer=peer, a=a, b=b, db=db, register=register, key=register(),
                           ring=ring, check=check, sent=sent, deliver=deliver,
                           claim=lambda **kwargs: queue.claim(db, call_alerts=True, **kwargs))


def test_only_capable_callee_gets_a_short_lived_opaque_wakeup(phones):
    p = phones
    for n, capability in enumerate([None, False, 1, "true"]):
        p.register(headers=p.b | {"X-Takt-Device-Id": DEVICE + str(n)}, token=TOKEN + str(n), capability=capability)
    p.register(p.caller, p.a | {"X-Takt-Device-Id": DEVICE + "caller"}, TOKEN + "caller")
    call_id = p.ring()
    assert queue.claim(p.db) == []
    job, = p.claim()
    assert p.deliver(job).status == "sent"
    token, payload, ttl = p.sent[0]
    assert token == TOKEN and 0 < ttl <= 60
    assert payload == {"type": "call_ring", "user_id": 2, "alert_id": job["alert_id"],
                       "expires_at_ms": int(job["expires_at"] * 1000)}
    assert call_id not in str(payload) and TOKEN not in str(job) and p.key not in str(job)
    # FCM can reach a phone before the provider has acknowledged the send.
    response = p.check(job)
    assert response.json == {"call_id": call_id, "user_id": 2, "expires_at_ms": payload["expires_at_ms"]}
    assert "no-store" in response.headers["Cache-Control"]
    assert p.check(job, DEVICE + "other").status_code == 404
    assert p.check({"alert_id": "f" * 32}).status_code == 404
    assert p.app.test_client().post(CHECK, json=["junk"]).status_code == 404
    assert p.app.test_client().get("/api/calls/" + call_id).status_code == 401
    assert p.peer.get("/api/state").json["incoming_call"]["id"] == call_id
    queue.finish(p.db, job, queue.Outcome("sent"))
    assert not p.claim() and p.check(job).status_code == 200


@pytest.mark.parametrize("status", ["active", "answer", "declined", "ended", "replaced", "blocked"])
def test_cancel_wins_over_reordered_ring_and_inflight_ack(phones, status):
    p = phones
    p.register(headers=p.b | {"X-Takt-Device-Id": DEVICE + "2"}, token=TOKEN + "2")
    call_id = p.ring()
    jobs = p.claim()
    assert len(jobs) == 2
    queue.finish(p.db, jobs[0], p.deliver(jobs[0]))
    path = "/api/calls/" + call_id
    if status == "replaced":
        other = p.ring()
    elif status == "blocked":
        assert p.peer.put("/api/users/1/block", headers=p.b).status_code == 200
    elif status == "answer":
        answer = {"type":"answer","description":{"type":"answer","sdp":"v=0"}}
        assert p.peer.post(path+"/signals",headers=p.b,json=answer).status_code == 201
    else:
        account, headers = (p.caller, p.a) if status == "ended" else (p.peer, p.b)
        assert account.patch(path, headers=headers, json={"status": status}).status_code == 200
    assert p.check(jobs[0], jobs[0]["device_id"]).status_code == 404
    assert p.deliver(jobs[1]).status == "skipped"
    queue.finish(p.db, jobs[1], queue.Outcome("sent"))
    new = p.claim()
    cancels = [job for job in new if job["cancelled"]]
    assert {job["alert_id"] for job in cancels} == {job["alert_id"] for job in jobs}
    for job in cancels:
        queue.finish(p.db, job, p.deliver(job))
    assert [payload["type"] for _, payload, _ in p.sent] == ["call_ring", "call_cancel", "call_cancel"]
    if status == "replaced":
        assert [j["call_id"] for j in new if not j["cancelled"]] == [other, other]
    else:
        assert not p.peer.get("/api/state").json["incoming_call"]
    assert not p.claim()


@pytest.mark.parametrize("change", ["quiet", "muted", "mentions", "restricted", "trashed", "blocked",
                                     "switch", "logout", "downgrade", "expired"])
def test_recheck_before_send_and_before_display(phones, change):
    p = phones
    call = p.ring()
    job, = p.claim()
    if change == "switch":
        p.register(p.caller, p.a | {"X-Takt-Device-Id": DEVICE})
        p.register()  # Returning to the first account must not resurrect its previous lease.
    elif change == "logout":
        assert p.peer.delete("/api/push/native", headers=p.b).status_code == 200
    elif change == "downgrade":
        p.register(capability=None)
    else:
        with closing(queue.connect(p.db)) as db:
            if change == "quiet":
                db.execute("INSERT INTO notification_settings VALUES(2,1,'00:00','00:00','UTC','now')")
            elif change in {"muted", "mentions"}:
                db.execute("INSERT INTO chat_notification_settings VALUES(2,1,?,'now')", (change,))
            elif change == "restricted":
                db.execute("UPDATE chat_members SET role='restricted' WHERE chat_id=1 AND user_id=2")
            elif change == "trashed":
                db.execute("UPDATE chat_members SET trashed_at='now' WHERE chat_id=1 AND user_id=1")
            elif change == "blocked":
                db.execute("INSERT INTO user_blocks VALUES(1,2,'now')")
            elif change == "expired":
                db.execute("UPDATE calls SET created_at=? WHERE id=?",
                           ((datetime.now(UTC) - timedelta(seconds=70)).isoformat(), call))
            db.commit()
    assert p.deliver(job).status == "skipped"
    assert not p.sent and p.check(job).status_code == 404


def test_no_delayed_call_after_muting_and_no_cancel_before_send(phones):
    p = phones
    with closing(queue.connect(p.db)) as db:
        db.execute("INSERT INTO chat_notification_settings VALUES(2,1,'muted','now')")
        db.commit()
        p.ring()
        db.execute("UPDATE chat_notification_settings SET mode='all' WHERE user_id=2")
        db.commit()
    assert not p.claim()
    call = p.ring()
    assert p.caller.patch("/api/calls/" + call, headers=p.a, json={"status": "ended"}).status_code == 200
    assert not p.claim()


def test_restart_recovers_ring_without_waiting_for_message_delivery(phones):
    p = phones
    p.ring()
    delivered = threading.Event()

    def deliver(job):
        result = p.deliver(job)
        delivered.set()
        return result

    worker = queue.DurablePushQueue(p.db, deliver, call_alerts=True)
    worker.start()
    try:
        assert delivered.wait(4)
    finally:
        worker.stop()
    assert len(p.sent) == 1 and p.sent[0][1]["type"] == "call_ring"


def test_worker_recovery_ttl_and_token_rotation_during_provider_io(phones):
    p = phones
    p.ring()
    old, = p.claim()
    assert not p.claim()
    now = time.time()
    new, = p.claim(now=now + 17)
    assert new["alert_id"] == old["alert_id"] and new["lease_token"] != old["lease_token"]
    assert p.deliver(old).status == "skipped"

    def rotated(config, token, payload):
        with closing(sqlite3.connect(p.db, timeout=.1)) as db:
            db.execute("UPDATE native_push_subscriptions SET token=? WHERE token=?", (TOKEN + "-new", token))
            db.commit()
        raise type("UnregisteredError", (Exception,), {})()

    assert p.deliver(new, rotated).reason == "expired"
    assert not p.claim(now=now + 65)
    assert p.check(old).status_code == 404
    with closing(queue.connect(p.db)) as db:
        assert db.execute("SELECT token FROM native_push_subscriptions").fetchone()[0] == TOKEN + "-new"
        assert not db.execute("SELECT 1 FROM call_push_deliveries").fetchone()


def test_existing_native_registration_stays_opted_out_until_authenticated_upgrade():
    with closing(sqlite3.connect(":memory:")) as db:
        db.executescript("""CREATE TABLE calls(id TEXT, status TEXT);
            CREATE TABLE call_signals(id INTEGER PRIMARY KEY, call_id TEXT);
            CREATE TABLE native_push_subscriptions(id INTEGER PRIMARY KEY, user_id INTEGER, device_id TEXT);
            INSERT INTO native_push_subscriptions VALUES(1,2,'old-phone');""")
        takt_calls.ensure_schema(db)
        takt_calls.ensure_schema(db)
        assert "receiver" in {row[1] for row in db.execute("PRAGMA table_info(call_signals)")}
        assert db.execute("SELECT call_alerts FROM native_push_subscriptions").fetchone()[0] == 0


def test_fcm_data_and_collapse_key_do_not_replace_chat_or_read_sync(monkeypatch):
    sent = []
    fake = SimpleNamespace(Message=SimpleNamespace, AndroidConfig=SimpleNamespace,
                           send=lambda message, app: sent.append(message))
    monkeypatch.setattr(server, "firebase_messaging", fake)
    monkeypatch.setattr(server, "firebase_app_for_config", lambda config: None)
    for kind in ("call_ring", "call_cancel", "read_sync", "reaction", "message"):
        server.send_fcm_push({"PUSH_TTL_SECONDS": 7}, TOKEN, {"type": kind, "alert_id": "opaque", "chat_id": 1})
    assert [m.android.collapse_key for m in sent] == ["call-opaque", "call-opaque", "read-1", "reaction-1", "chat-1"]
    assert all(m.android.ttl == timedelta(seconds=7) and m.android.priority == "high" for m in sent)
