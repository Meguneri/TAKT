import hashlib
import sqlite3

import pytest
import app as module
from test_app import auth_headers, demo_login, make_test_app


def fixture(tmp_path):
    application = make_test_app(tmp_path)
    device = 'device-refresh-ordering'
    secret = 'registration-secret-' + 's' * 32
    with application.app_context():
        db = module.get_db()
        db.execute('''INSERT INTO native_push_subscriptions
          (user_id,device_id,platform,token,refresh_secret_hash,created_at,last_used_at)
          VALUES(2,?,'android',?,?, 'now','now')''',
          (device, 'token-initial-' + 't' * 32, hashlib.sha256(secret.encode()).hexdigest()))
        db.commit()
    return application, application.test_client(), device, secret


def refresh(client, device, secret, suffix, version=None):
    body = {'device_id': device, 'registration_key': secret, 'token': 'token-' + suffix + '-' + 't' * 32}
    if version is not None:
        body['refresh_version'] = version
    return client.post('/api/push/native/refresh', json=body)


def saved_token(application):
    with sqlite3.connect(application.config['DATABASE']) as db:
        return db.execute('SELECT token FROM native_push_subscriptions').fetchone()[0]


def test_late_older_refresh_cannot_replace_newer_token(tmp_path):
    application, client, device, secret = fixture(tmp_path)
    assert refresh(client, device, secret, 'newest', 3).status_code == 200
    for version in (2, 1, 0, 3, None):
        assert refresh(client, device, secret, 'late', version).status_code == 409
    assert saved_token(application).startswith('token-newest-')
    assert refresh(client, device, secret, 'newest', 3).status_code == 200
    assert refresh(client, device, secret, 'later', 4).status_code == 200


def test_legacy_refresh_remains_supported_until_versioned_client(tmp_path):
    application, client, device, secret = fixture(tmp_path)
    assert refresh(client, device, secret, 'legacy').status_code == 200
    assert refresh(client, device, secret, 'legacy-again').status_code == 200
    assert saved_token(application).startswith('token-legacy-again-')


def test_refresh_key_validation_and_update_are_serialized_with_registration_rotation(tmp_path, monkeypatch):
    application, client, device, secret = fixture(tmp_path)
    original = module.hmac.compare_digest
    old_hash = hashlib.sha256(secret.encode()).hexdigest()
    blocked = []

    def compare(left, right):
        if left == old_hash:
            with sqlite3.connect(application.config['DATABASE'], timeout=0) as competing:
                try:
                    competing.execute("UPDATE native_push_subscriptions SET refresh_secret_hash='rotated'")
                except sqlite3.OperationalError as error:
                    assert 'locked' in str(error)
                    blocked.append(True)
        return original(left, right)

    monkeypatch.setattr(module.hmac, 'compare_digest', compare)
    assert refresh(client, device, secret, 'current', 1).status_code == 200
    assert blocked == [True], 'A new login must not rotate the key between validation and mutation'


@pytest.mark.parametrize('version', [-1, 1.5, True, '1', 9007199254740992])
def test_invalid_refresh_version_is_rejected(tmp_path, version):
    application, client, device, secret = fixture(tmp_path)
    assert refresh(client, device, secret, 'invalid', version).status_code == 400
    assert saved_token(application).startswith('token-initial-')


@pytest.mark.parametrize('action', ['rotate', 'logout'])
def test_revoked_or_rotated_registration_cannot_refresh(tmp_path, action):
    application, client, device, secret = fixture(tmp_path)
    assert refresh(client, device, secret, 'current', 4).status_code == 200
    replacement = 'new-registration-' + 's' * 32
    with sqlite3.connect(application.config['DATABASE']) as db:
        if action == 'logout':
            db.execute('DELETE FROM native_push_subscriptions')
        else:
            db.execute('UPDATE native_push_subscriptions SET refresh_secret_hash=?, refresh_version=0',
                       (hashlib.sha256(replacement.encode()).hexdigest(),))
    assert refresh(client, device, secret, 'stale', 5).status_code == 404
    if action == 'rotate':
        assert refresh(client, device, replacement, 'new-registration', 1).status_code == 200
        assert saved_token(application).startswith('token-new-registration-')


def test_authenticated_registration_rotates_key_and_resets_sequence(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    monkeypatch.setattr(module, 'fcm_configured', lambda _: True)
    client = application.test_client()
    device = 'authenticated-phone-refresh'
    csrf = demo_login(client, device)
    headers = auth_headers(csrf) | {'X-Takt-Device-Id': device}
    body = {'platform': 'android', 'token': 'token-authenticated-' + 't' * 32}
    first = client.put('/api/push/native', json=body, headers=headers)
    assert first.status_code == 200
    old_secret = first.json['registration_key']
    assert refresh(client, device, old_secret, 'old-sequence', 9).status_code == 200
    second = client.put('/api/push/native', json=body, headers=headers)
    assert second.status_code == 200
    new_secret = second.json['registration_key']
    assert new_secret != old_secret
    assert refresh(client, device, old_secret, 'late-old-sequence', 10).status_code == 404
    assert refresh(client, device, new_secret, 'new-sequence', 1).status_code == 200
