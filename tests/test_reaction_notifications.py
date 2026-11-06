import json
import sqlite3

import pytest
import app as module
import takt_push_queue as queue
from test_app import auth_headers
from test_push_outbox_integration import fixture, send


def setup_reaction(tmp_path, monkeypatch):
    app, owner, headers, sent = fixture(tmp_path, monkeypatch)
    message = send(owner, headers)
    actor = app.test_client()
    login = actor.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'})
    actor_headers = auth_headers(login.get_json()['csrf_token'])
    return app, owner, headers, actor, actor_headers, message, sent


def react(actor, headers, message, active=True):
    response = actor.put(f'/api/messages/{message}/reactions', headers=headers, json={'emoji': '❤️', 'active': active})
    assert response.status_code == 200
    return response.get_json()


def reaction_jobs(app):
    with queue.connect(app.config['DATABASE']) as db:
        return [dict(row) for row in db.execute('SELECT * FROM push_deliveries WHERE event_id>0')]


def test_reaction_to_read_own_message_reaches_author_once_on_each_transport(tmp_path, monkeypatch):
    app, owner, headers, actor, actor_headers, message, sent = setup_reaction(tmp_path, monkeypatch)
    with queue.connect(app.config['DATABASE']) as db:
        db.execute('INSERT OR REPLACE INTO chat_read_state(user_id,chat_id,last_read_message_id,updated_at) VALUES(1,1,?,?)', (message, module.utc_now()))
    react(actor, actor_headers, message)
    react(actor, actor_headers, message)  # retry of the same desired state
    jobs = reaction_jobs(app)
    assert len(jobs) == 2 and {job['user_id'] for job in jobs} == {1}
    for job in jobs:
        assert module.deliver_queued_push(app.config, job).status == 'sent'
    assert {entry[0] for entry in sent} == {'native', 'web'}
    for _, _, payload in sent:
        assert payload['type'] == 'reaction' and payload['sender_id'] == 2
        assert payload['notification_id'] == jobs[0]['event_id']
        assert payload['message_id'] == message and '❤️' in payload['body']
    with queue.connect(app.config['DATABASE']) as db:
        event = db.execute('SELECT * FROM realtime_events WHERE id=?', (jobs[0]['event_id'],)).fetchone()
        assert event['user_id'] == 1 and json.loads(event['payload'])['action'] == 'reaction-notification'


def test_own_reaction_and_removal_do_not_notify(tmp_path, monkeypatch):
    app, owner, headers, actor, actor_headers, message, _ = setup_reaction(tmp_path, monkeypatch)
    react(owner, headers, message)
    assert reaction_jobs(app) == []
    react(actor, actor_headers, message)
    react(actor, actor_headers, message, False)
    assert len(reaction_jobs(app)) == 2
    for job in reaction_jobs(app):
        assert module.deliver_queued_push(app.config, job).status == 'skipped'


def test_fast_remove_and_readd_do_not_resurrect_old_queued_reaction(tmp_path, monkeypatch):
    app, _, _, actor, headers, message, _ = setup_reaction(tmp_path, monkeypatch)
    react(actor, headers, message)
    old = reaction_jobs(app)
    react(actor, headers, message, False)
    react(actor, headers, message)
    for job in old:
        assert module.deliver_queued_push(app.config, job).status == 'skipped'
    for job in reaction_jobs(app)[2:]:
        assert module.deliver_queued_push(app.config, job).status == 'sent'


@pytest.mark.parametrize('change', ['muted', 'mentions', 'quiet', 'blocked', 'removed', 'deleted', 'rotated', 'account'])
def test_delayed_reaction_rechecks_recipient_and_device(tmp_path, monkeypatch, change):
    app, _, _, actor, headers, message, sent = setup_reaction(tmp_path, monkeypatch)
    react(actor, headers, message)
    jobs = reaction_jobs(app)
    with queue.connect(app.config['DATABASE']) as db:
        if change in ('muted', 'mentions'):
            db.execute('INSERT OR REPLACE INTO chat_notification_settings(user_id,chat_id,mode,updated_at) VALUES(1,1,?,?)', (change, module.utc_now()))
        elif change == 'quiet':
            monkeypatch.setattr(module, 'quiet_hours_active', lambda _: True)
        elif change == 'blocked':
            db.execute('INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(1,2,?)', (module.utc_now(),))
        elif change == 'removed':
            db.execute('UPDATE chat_members SET removed_at=? WHERE chat_id=1 AND user_id=1', (module.utc_now(),))
        elif change == 'deleted':
            db.execute('UPDATE messages SET deleted_at=? WHERE id=?', (module.utc_now(), message))
        elif change == 'rotated':
            db.execute("UPDATE native_push_subscriptions SET token='changed' WHERE user_id=1")
            db.execute("UPDATE push_subscriptions SET auth='changed' WHERE user_id=1")
        else:
            db.execute('UPDATE native_push_subscriptions SET user_id=2 WHERE user_id=1')
            db.execute('UPDATE push_subscriptions SET user_id=2 WHERE user_id=1')
    for job in jobs:
        assert module.deliver_queued_push(app.config, job).status == 'skipped'
    assert not sent


def test_existing_outbox_migrates_without_changing_message_jobs(tmp_path):
    db = sqlite3.connect(tmp_path / 'old.db')
    for statement in queue.SCHEMA:
        db.execute(statement)
    queue.ensure_schema(db)
    queue.ensure_schema(db)
    assert 'event_id' in {row[1] for row in db.execute('PRAGMA table_info(push_deliveries)')}
    db.close()
