"""Competing answers cannot mix peers, disclose device data or end the winning connection."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import sqlite3
import threading

import pytest
import takt_calls

from test_app import auth_headers
from test_call_transport import start


@pytest.mark.parametrize("legacy", [(False,False), (True,True), (True,False)])
def test_simultaneous_answers_and_late_hangup(tmp_path, legacy):
    app, caller, a, phone, b, call_id = start(tmp_path)
    laptop = app.test_client()
    login = laptop.post("/api/auth/login", json={"username":"anton", "password":"demo12345"})
    devices = [(phone,b), (laptop,auth_headers(login.json["csrf_token"]))]
    path = "/api/calls/" + call_id
    signals = path + "/signals"
    assert caller.post(signals,headers=a,json={"type":"offer","description":{"sdp":"v=0"}}).status_code == 201
    for index, (client,headers) in enumerate(devices):
        assert client.post(signals,headers=headers,json={"type":"answer"}).status_code == 400
        ice = {"type":"candidate", "candidate":{"candidate":"candidate:"+str(index)}}
        assert client.post(signals,headers=headers,json=ice).status_code == 201
    assert caller.get(signals).json["signals"] == []
    assert caller.get(path).json["call"]["status"] == "ringing"
    gate = threading.Barrier(2,timeout=5)

    def answer(index):
        return {"type":"answer","description":{"type":"answer","sdp":"v=0 "+str(index)}}

    def pick_up(index):
        client, headers = devices[index]
        gate.wait()
        if legacy[index]:
            return client.patch(path,headers=headers,json={"status":"active"}).status_code
        return client.post(signals,headers=headers,json=answer(index)).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(pick_up, range(2)))
    assert sum(status < 300 for status in outcomes) == 1
    winner = outcomes.index(min(outcomes))
    assert outcomes[winner] == (200 if legacy[winner] else 201)
    assert outcomes[1-winner] == (409 if legacy[1-winner] else 410)
    owner, b = devices[winner]
    other, c = devices[1-winner]
    if legacy[winner]:
        assert owner.post(signals,headers=b,json=answer(winner)).status_code == 201
    # The winning client's idempotent follow-up must still succeed.
    assert owner.patch(path,headers=b,json={"status":"active"}).status_code == 200
    assert other.get(signals).status_code == other.get(path+"/ice").status_code == 410
    assert other.post(signals,headers=c,json=answer(1-winner)).status_code == 410
    for status in ("active","declined","ended"):
        assert other.patch(path,headers=c,json={"status":status}).status_code == 409
    assert caller.get(path).json["call"]["status"] == "active"
    delivered = caller.get(signals).json["signals"]
    assert [item["payload"]["type"] for item in delivered] == ["candidate","answer"]
    assert delivered[0]["payload"]["candidate"]["candidate"] == "candidate:"+str(winner)
    assert delivered[1]["payload"] == answer(winner)
    assert owner.post(signals,headers=b,json={"type":"restart"}).status_code == 201
    assert owner.get(path+"/ice").status_code == 200
    with closing(sqlite3.connect(app.config["DATABASE"])) as db:
        binding = db.execute("SELECT receiver FROM call_receivers WHERE call_id=?", (call_id,)).fetchone()[0]
        for endpoint in (path,signals,"/api/state"):
            assert binding not in caller.get(endpoint).text
        assert owner.patch(path,headers=b,json={"status":"ended"}).status_code == 200
        assert not db.execute("SELECT 1 FROM call_receivers WHERE call_id=?", (call_id,)).fetchone()
        assert not db.execute("SELECT 1 FROM call_signals WHERE call_id=?", (call_id,)).fetchone()
        assert not db.execute("SELECT 1 FROM messages WHERE client_id=?", ("call-"+call_id,)).fetchone()


@pytest.mark.parametrize("method", ["signals", "active"])
def test_late_answer_from_revoked_session_cannot_claim_call(tmp_path, monkeypatch, method):
    app, caller, _, phone, headers, call_id = start(tmp_path)
    path = "/api/calls/" + call_id

    def revoke_after_login(connection, user_id, **_):
        connection.execute("UPDATE app_session_bindings SET revoked_at='now' WHERE user_id=?", (user_id,))
        connection.commit()
        return 0

    with monkeypatch.context() as patch:
        patch.setattr(takt_calls, "expire", revoke_after_login)
        if method == "signals":
            result = phone.post(path+"/signals", headers=headers, json={"type":"answer","description":{"sdp":"v=0"}})
        else:
            result = phone.patch(path,headers=headers,json={"status":"active"})
        assert result.status_code == 401 and result.json["code"] == "SESSION_REVOKED"
    assert caller.get(path).json["call"]["status"] == "ringing"
    assert not caller.get(path+"/signals").json["signals"]
    with closing(sqlite3.connect(app.config["DATABASE"])) as db:
        assert not db.execute("SELECT 1 FROM call_receivers WHERE call_id=?", (call_id,)).fetchone()
