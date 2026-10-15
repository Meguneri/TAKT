"""Trusted bundled hero stickers; client URLs and dimensions are never accepted."""
import json
from pathlib import Path

CATALOG = json.loads((Path(__file__).parent / 'static/packs/hots/catalog.json').read_text(encoding='utf-8'))
STICKER_PREFIX = '__TAKT_STICKER__:1:'
HEROES = {f"hots-{hero['id']}": hero for hero in CATALOG['heroes']}
STICKER_SQL = 'm.body IN (' + ','.join(f"'{STICKER_PREFIX}{key}'" for key in HEROES) + ')'


def sticker_media(provider_id):
    hero = HEROES.get(provider_id)
    if not hero:
        return None
    url = f"/api/packs/hots/stickers-v1.svg#{hero['id']}"
    return dict(provider='takt', provider_id=provider_id, kind='sticker', url=url, preview_url=url,
                title=f"{hero['ru']} · {hero['emotion']}", width=512, height=512)


def sticker_from_body(body):
    return sticker_media(body[len(STICKER_PREFIX):]) if body.startswith(STICKER_PREFIX) else None
