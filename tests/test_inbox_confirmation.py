"""A bulk Inbox action only dismisses the cards that the user reviewed."""
from datetime import UTC, datetime, timedelta

from app import get_db
from test_app import auth_headers, demo_login, make_test_app


def test_conditional_done_survives_postpone_new_message_and_repeat(tmp_path):
    app = make_test_app(tmp_path)
    first, second, sender = (app.test_client() for _ in range(3))
    first_headers, second_headers = auth_headers(demo_login(first)), auth_headers(demo_login(second))
    login = sender.post("/api/auth/login", json={"username": "anton", "password": "demo12345"})
    sender_headers = auth_headers(login.get_json()["csrf_token"])

    def inbox():
        return {item["id"]: item for item in first.get("/api/state").get_json()["inbox"]}

    original = inbox()

    def confirmed(item_id):
        return {"status": "done", "expected_status": "active", "expected_message_id": original[item_id]["message_id"]}

    def finish(item_id, **changes):
        return first.patch(f"/api/inbox/{item_id}", headers=first_headers, json=confirmed(item_id) | changes)

    # The ordinary active card is upserted in place when a new message arrives.
    assert sender.patch("/api/inbox/1", headers=sender_headers, json=confirmed(1)).status_code == 404
    response = sender.post("/api/chats/1/messages", headers=sender_headers, json={"body": "After review"})
    assert response.status_code == 201
    changed = finish(1)
    assert changed.status_code == 409
    assert changed.get_json()["code"] == "INBOX_STATUS_CHANGED"
    assert changed.get_json()["status"] == "active"
    assert inbox()[1]["message_id"] != original[1]["message_id"]

    remind_at = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    later = {"status": "later", "remind_at": remind_at, "note": "Private note"}
    assert second.patch("/api/inbox/2", headers=second_headers, json=later).status_code == 200
    postponed = inbox()[2]
    changed = finish(2)
    assert changed.status_code == 409
    assert changed.get_json()["status"] == "later"
    assert "Private note" not in changed.get_data(as_text=True)
    assert inbox()[2] == postponed

    for invalid in (False, 0, -1, "4", 2**63, 4.5):
        assert finish(3, expected_message_id=invalid).status_code == 400
    assert finish(3, expected_status="later").status_code == 400
    assert finish(3, status="active").status_code == 400
    assert finish(3, expected_message_id=None).status_code == 409
    done = finish(3)
    repeated = second.patch("/api/inbox/3", headers=second_headers, json=confirmed(3))
    assert done.status_code == repeated.status_code == 200
    assert done.get_json() == repeated.get_json() and repeated.get_json()["status"] == "done"
    assert 3 not in inbox()

    with app.app_context():
        db = get_db()
        db.execute("UPDATE inbox_items SET message_id=NULL WHERE id=4")
        db.commit()
    assert finish(4).status_code == 409
    assert finish(4, expected_message_id=None).status_code == 200
    assert first.patch("/api/inbox/1", headers=first_headers,
                       json={"status": "done", "expected_status": "active"}).status_code == 200
    # Legacy clients still intentionally dismiss a snoozed reminder.
    assert first.patch("/api/inbox/2", headers=first_headers, json={"status": "done"}).status_code == 200
    assert 2 not in inbox()
