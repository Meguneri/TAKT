from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest

import app as module
from test_app import auth_headers, make_test_app


@pytest.mark.parametrize('action', ['delete', 'recovery'])
@pytest.mark.parametrize('body', ['late private draft', ''])
def test_inflight_draft_cannot_reappear_or_clear_after_credentials_retired(tmp_path, monkeypatch, action, body):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, writer, recovered = [application.test_client() for _ in range(3)]
    token = owner.post('/api/auth/register', json={'username': 'draft_owner', 'display_name': 'Owner', 'password': 'strong-pass'}).json['csrf_token']
    writer.set_cookie('session', owner.get_cookie('session').value)
    recovery_code = owner.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'strong-pass'}).json['recovery_code']
    state = owner.get('/api/state').json
    user_id = state['current_user']['id']
    chat_id = next(chat['id'] for chat in state['chats'] if chat['saved'])
    assert owner.put(f'/api/chats/{chat_id}/draft', headers=auth_headers(token), json={'body': 'previous private draft'}).status_code == 200
    with application.app_context():
        event_count = module.get_db().execute('SELECT COUNT(*) FROM realtime_events WHERE user_id=?', (user_id,)).fetchone()[0]
    entered, release = Event(), Event()
    original_json = application.request_class.get_json

    def delayed_body(request, *args, **kwargs):
        result = original_json(request, *args, **kwargs)
        if request.path.endswith('/draft') and request.method == 'PUT':
            entered.set()
            assert release.wait(15)
        return result

    monkeypatch.setattr(application.request_class, 'get_json', delayed_body)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(lambda: writer.put(f'/api/chats/{chat_id}/draft', headers=auth_headers(token), json={'body': body}))
        try:
            assert entered.wait(10)
            if action == 'delete':
                retired = owner.delete('/api/account', headers=auth_headers(token), json={
                    'current_password': 'strong-pass', 'confirmation': 'draft_owner',
                })
            else:
                retired = recovered.post('/api/auth/recover', json={
                    'username': 'draft_owner', 'recovery_code': recovery_code, 'new_password': 'new-strong-pass',
                })
            assert retired.status_code == 200
        finally:
            release.set()
        result = pending.result(timeout=10)
    assert result.status_code == 401 and result.json['code'] == 'SESSION_REVOKED'
    with application.app_context():
        db = module.get_db()
        draft = db.execute('SELECT body FROM drafts WHERE user_id=? AND chat_id=?', (user_id, chat_id)).fetchone()
        assert (draft['body'] if draft else None) == ('previous private draft' if action == 'recovery' else None)
        assert db.execute('SELECT COUNT(*) FROM realtime_events WHERE user_id=?', (user_id,)).fetchone()[0] == (event_count if action == 'recovery' else 0)


def test_valid_draft_save_and_both_clear_methods_keep_event_sync(tmp_path):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner = application.test_client()
    token = owner.post('/api/auth/register', json={'username': 'draft_owner', 'display_name': 'Owner', 'password': 'strong-pass'}).json['csrf_token']
    state = owner.get('/api/state').json
    user_id = state['current_user']['id']
    chat_id = next(chat['id'] for chat in state['chats'] if chat['saved'])
    endpoint = f'/api/chats/{chat_id}/draft'
    for clear_method in ('put', 'delete'):
        saved = owner.put(endpoint, headers=auth_headers(token), json={'body': 'unchanged draft mechanics'})
        assert saved.status_code == 200 and saved.json['event_cursor'] > 0
        cleared = getattr(owner, clear_method)(endpoint, headers=auth_headers(token), **({'json': {'body': ''}} if clear_method == 'put' else {}))
        assert cleared.status_code == 200 and cleared.json['event_cursor'] > saved.json['event_cursor']
        with application.app_context():
            assert not module.get_db().execute('SELECT 1 FROM drafts WHERE user_id=? AND chat_id=?', (user_id, chat_id)).fetchone()
