import io
import sqlite3

import pytest
import app as app_module
import takt_push_queue as queue
from test_push_outbox_integration import fixture


@pytest.mark.parametrize('kind,body,expected', [
    ('text', ':hots_brightwing_happy:', 'Эмодзи'),
    ('text', 'Привет :hots_brightwing_happy:!', 'Привет Эмодзи!'),
    ('text', 'Привет ||секрет||!', 'Привет Скрытый текст!'),
    ('image', '', 'Фото'), ('video', '', 'Видео'),
    ('image', 'Подпись к фотографии', 'Подпись к фотографии'),
])
def test_push_uses_human_labels_without_changing_messages(tmp_path, monkeypatch, kind, body, expected):
    application, client, headers, sent = fixture(tmp_path, monkeypatch)
    monkeypatch.setattr(app_module, 'schedule_push_for_message', lambda *args: None)
    if kind == 'text':
        response = client.post('/api/chats/1/messages', headers=headers, json={'body': body, 'client_id': 'preview'})
    else:
        response = client.post('/api/chats/1/attachments', headers=headers, data={
            'file': (io.BytesIO(b'fixture'), 'image.jpg' if kind == 'image' else 'movie.mp4'),
            'body': body, 'client_id': 'preview'})
    assert response.status_code == 201
    message_id = response.get_json()['message']['id']
    for job in queue.claim(application.config['DATABASE']):
        assert app_module.deliver_queued_push(application.config, job).status == 'sent'
    assert len(sent) == 2
    assert all(item[2]['body'] == expected for item in sent)
    with sqlite3.connect(application.config['DATABASE']) as db:
        stored = db.execute('SELECT body FROM messages WHERE id=?', (message_id,)).fetchone()[0]
    assert stored == (body or ('image.jpg' if kind == 'image' else 'movie.mp4'))


def test_spoilers_are_masked_before_preview_clipping():
    source = 'Начало ||' + 'секрет ' * 100 + '|| конец'
    assert app_module.message_preview_slice(source) == 'Начало Скрытый текст конец'
    assert app_module.message_preview_slice('||секрет||') == '||секрет||'
    for literal in ['`||код||`', '```||код||```', r'\||обычный текст', 'https://example.com/a||b||c']:
        assert app_module.conceal_message_spoilers(literal) == literal
    compact = app_module.event_payload_json({'body': source, 'extra': 'x' * 13000})
    assert 'секрет' not in compact
