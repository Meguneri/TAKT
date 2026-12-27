"""Temporary ICE configuration, terminal call cleanup and resuming an interrupted call."""
import base64
from contextlib import closing
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import sqlite3
import time

import pytest

import takt_calls
from test_app import auth_headers, demo_login, make_test_app


def start(tmp_path):
    app = make_test_app(tmp_path, TURN_SECRET='local-fixture-' * 4,
                        TURN_URLS='turn:relay.invalid:3478?transport=udp,turns:relay.invalid:5349?transport=tcp')
    caller, callee = app.test_client(), app.test_client()
    c = auth_headers(demo_login(caller))
    b = auth_headers(callee.post('/api/auth/login', json={'username':'anton','password':'demo12345'}).json['csrf_token'])
    created = caller.post('/api/chats/1/calls', json={'mode':'video'}, headers=c)
    assert created.status_code == 201 and created.json['call']['ring_timeout'] == 60
    key = created.json['call']['id']
    return app, caller, c, callee, b, key


@pytest.mark.parametrize("bad", [
    "turn:login@relay.invalid:3478", "turns:relay.invalid:65536", "turns:relay.invalid:0",
    "turns:relay.invalid?transport=udp", "https://relay.invalid", "turn:relay.invalid\nx",
    "turn:[::xy]", "turn:relay.invalid/secret", "stun:stun.example", "turn:relay.invalid?key=secret",
])
def test_no_malformed_or_mixed_servers(bad):
    config = {'TURN_SECRET':'x' * 32,'STUN_URLS':'','TURN_URLS':'turn:one.example,'+bad}
    assert takt_calls.routes(config) == {'ice_servers':[], 'expires_at':None}
    assert not takt_calls.routes({**config,'TURN_SECRET':'short','TURN_URLS':'turn:[::1]:3478'})['ice_servers']
    assert takt_calls.routes({})['ice_servers'] == [{'urls':[takt_calls.DEFAULT_STUN]}]


def test_ice_requires_membership_and_issues_ephemeral_credentials(tmp_path):
    app, caller, c, callee, _, key = start(tmp_path)
    path = '/api/calls/'+key
    stranger = app.test_client()
    assert stranger.get(path+'/ice').status_code == 401
    assert stranger.post('/api/auth/register',json={'username':'outside_rtc','display_name':'Денис',
                                                     'password':'demo-no-providers-120246'}).status_code == 201
    assert stranger.get(path+'/ice').status_code == 404
    response = callee.get(path+'/ice')
    assert response.status_code == 200 and 'no-store' in response.headers['Cache-Control']
    secret = app.config['TURN_SECRET']
    assert secret not in response.text and key not in response.text
    payload = response.json
    stun, turn = payload['ice_servers']
    assert 'credential' not in stun and len(turn['urls']) == 2
    expiry, name = turn['username'].split(':')
    assert 3500 < int(expiry) - time.time() <= 3601 and len(name) >= 14
    assert int(expiry) == payload['expires_at']
    expected = hmac.new(secret.encode(),turn['username'].encode(),hashlib.sha1).digest()
    assert base64.b64decode(turn['credential']) == expected
    assert caller.get(path+'/ice').json['ice_servers'][1]['username'] != turn['username']
    for endpoint in [path, '/api/state', path+'/signals']:
        info = callee.get(endpoint).text
        assert turn['credential'] not in info and secret not in info
    assert caller.patch(path,headers=c,json={'status':'ended'}).status_code == 200
    assert caller.get(path+'/ice').status_code == 409


def test_ringing_expires_once_even_after_process_loss(tmp_path):
    app, caller, c, callee, b, key = start(tmp_path)
    path = '/api/calls/'+key
    assert caller.post(path+'/signals',headers=c,json={'type':'offer'}).status_code == 201
    assert callee.get('/api/state').json['incoming_call']['id'] == key
    old = (datetime.now(UTC)-timedelta(seconds=65)).isoformat()
    with closing(sqlite3.connect(app.config['DATABASE'])) as db:
        db.execute('UPDATE calls SET created_at=? WHERE id=?',(old,key))
        db.commit()
        for _ in range(2):
            assert not callee.get('/api/state').json['incoming_call']
            assert caller.get(path).json['call']['status'] == 'ended'
            assert callee.patch(path,headers=b,json={'status':'active'}).status_code == 409
            assert caller.post(path+'/signals',headers=c,json={'type':'offer'}).status_code == 409
        assert not db.execute('SELECT 1 FROM call_signals WHERE call_id=?',(key,)).fetchone()
        assert db.execute('SELECT count(*) FROM messages WHERE client_id=?',('call-'+key,)).fetchone()[0] == 1


def test_reconnect_has_one_offerer_one_call_no_false_missed(tmp_path):
    app, caller, c, callee, b, key = start(tmp_path)
    path = '/api/calls/'+key
    for account, headers, bad in [(caller,c,'answer'),(callee,b,'offer'),(caller,c,'restart')]:
        assert account.post(path+'/signals',headers=headers,json={'type':bad}).status_code == 409
    assert caller.patch(path,headers=c,json={'status':'active'}).status_code == 409
    assert callee.patch(path,headers=b,json={'status':'active'}).status_code == 200
    assert callee.patch(path,headers=b,json={'status':'declined'}).status_code == 409
    assert callee.post(path+'/signals',headers=b,json={'type':'restart'}).status_code == 201
    assert caller.post(path+'/signals',headers=c,json={'type':'offer','description':{'sdp':'v=0'}}).status_code == 201
    assert callee.post(path+'/signals',headers=b,json={'type':'answer','description':{'sdp':'v=0'}}).status_code == 201
    assert [s['payload']['type'] for s in caller.get(path+'/signals').json['signals']] == ['restart','answer']
    assert caller.post(path+'/signals',headers=c,json=['invalid']).status_code == 400
    assert caller.patch(path,headers=c,json={'status':'ended'}).status_code == 200
    with closing(sqlite3.connect(app.config['DATABASE'])) as db:
        assert not db.execute('SELECT 1 FROM call_signals WHERE call_id=?',(key,)).fetchone()
        assert not db.execute('SELECT 1 FROM messages WHERE client_id=?',('call-'+key,)).fetchone()
