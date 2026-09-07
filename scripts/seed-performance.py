"""Create synthetic fixtures only in the audit runner's explicitly isolated database."""
from pathlib import Path
import os
import sqlite3
import sys
import wave
from datetime import datetime, timedelta, UTC
from PIL import Image

root = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
if Path(os.environ.get('TAKT_DATABASE', '')).resolve() != root / 'audit.sqlite3':
    raise SystemExit('Refusing to seed a database outside the audit fixture directory')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app

with app.test_client() as client:
    assert client.post('/api/auth/demo').status_code == 200
with sqlite3.connect(app.config['DATABASE']) as db:
    now = datetime.now(UTC)
    for index in range(600):
        created = (now - timedelta(days=600-index)).isoformat(timespec='seconds')
        db.execute('INSERT INTO messages(chat_id,sender_id,body,kind,client_id,created_at) VALUES(?,?,?,?,?,?)',
                   (1, 2 if index % 2 else 1, f'Проверка истории {index+1}. ' + 'Текст сообщения. ' * (index % 4 + 2), 'text', f'audit-{index}', created))
    for index in range(4):
        width, height = (1600, 900) if index % 2 else (900, 1600)
        name = f'audit-image-{index}.png'
        path = root / 'uploads' / name
        Image.effect_noise((width, height), 80).convert('RGB').save(path)
        created = (now - timedelta(minutes=4-index)).isoformat(timespec='seconds')
        aid = db.execute('INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,width,height,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
                         (2, 3, name, name, 'image/png', path.stat().st_size, width if index < 2 else None, height if index < 2 else None, 'file', created)).lastrowid
        mid = db.execute('INSERT INTO messages(chat_id,sender_id,body,kind,attachment_id,created_at) VALUES(?,?,?,?,?,?)',
                         (2, 3, f'Проверка фото {index+1}', 'text', aid, created)).lastrowid
        db.execute('INSERT INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,0)', (mid, aid))
    voice = root / 'uploads' / 'audit-voice.wav'
    with wave.open(str(voice), 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(b'\0\0' * 8000 * 30)
    created = now.isoformat(timespec='seconds')
    aid = db.execute('INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at) VALUES(?,?,?,?,?,?,?,?)',
                     (1, 2, voice.name, voice.name, 'audio/wav', voice.stat().st_size, 'voice', created)).lastrowid
    mid = db.execute('INSERT INTO messages(chat_id,sender_id,body,kind,attachment_id,created_at) VALUES(?,?,?,?,?,?)',
                     (1, 2, '', 'voice', aid, created)).lastrowid
    db.execute('INSERT INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,0)', (mid, aid))
print('Created 600 messages and 4 original PNGs in an isolated audit database')
