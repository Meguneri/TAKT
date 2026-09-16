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
    avatar_dir = root / 'uploads' / 'profile-avatars'
    avatar_dir.mkdir(parents=True, exist_ok=True)
    for user_id, color in [(1, '#725fd1'), (2, '#268c76'), (3, '#cf6d50')]:
        avatar_name = f'audit-avatar-{user_id}.webp'
        avatar_path = avatar_dir / avatar_name
        Image.new('RGB', (128, 128), color).save(avatar_path, 'WEBP', quality=88)
        db.execute(
            'INSERT INTO profile_avatars(user_id,storage_key,content_type,size,updated_at) VALUES(?,?,?,?,?)',
            (user_id, avatar_name, 'image/webp', avatar_path.stat().st_size, now.isoformat(timespec='seconds')),
        )
        db.execute('UPDATE users SET avatar=? WHERE id=?', (f'/api/users/{user_id}/avatar?v=audit-{user_id}', user_id))
    # A real image in the media conversation header exercises offline avatar
    # recovery on both layouts (the demo group normally uses text initials).
    db.execute('UPDATE chats SET avatar=? WHERE id=2', ('/api/users/3/avatar?v=audit-3',))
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
                         (2, 3, '' if index == 0 else f'Проверка фото {index+1}', 'text', aid, created)).lastrowid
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
print('Created 3 profile avatars, 600 messages and 4 original PNGs in an isolated audit database')
