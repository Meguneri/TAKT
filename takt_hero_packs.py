"""Trusted bundled emoji and hero stickers; client URLs and dimensions are never accepted."""
import json
from pathlib import Path

CATALOG = json.loads((Path(__file__).parent / 'static/packs/hots/catalog.json').read_text(encoding='utf-8'))
TAKT_PACKS = json.loads((Path(__file__).parent / 'static/packs/takt/catalog.json').read_text(encoding='utf-8'))
STICKER_PREFIX = '__TAKT_STICKER__:1:'
HEROES = {f"hots-{hero['id']}": hero for hero in CATALOG['heroes']}
UNICODE_EMOJIS = set(json.loads((Path(__file__).parent / 'static/packs/emoji.json').read_text(encoding='utf-8')))
EMOJIS = {
    f":hots_{hero['id']}_{emotion}:": f"{hero['ru']} · {ru}"
    for hero in CATALOG['heroes'] for emotion, ru, _ in CATALOG['emotions']
}
TAKT_FALLBACKS = {}
for pack in TAKT_PACKS:
    for item_id, ru, _, _, fallback in pack['items']:
        token = f":takt_{pack['id']}_{item_id}:"
        EMOJIS[token] = f"{pack['ru']} · {ru}"
        TAKT_FALLBACKS[token] = fallback
PACK_FILES = {'stickers-v1.svg', 'emojis-v1.svg'} | {
    hero[key] for hero in CATALOG['heroes'] for key in ('stickerPack', 'emojiPack') if key in hero
}
BUNDLED_SVG_PATHS = {f'packs/hots/{name}' for name in PACK_FILES} | {
    f"packs/takt/{pack['id']}-v1.svg" for pack in TAKT_PACKS
}
STICKER_SQL = 'm.body IN (' + ','.join(f"'{STICKER_PREFIX}{key}'" for key in HEROES) + ')'


def sticker_media(provider_id):
    hero = HEROES.get(provider_id)
    if not hero:
        return None
    url = f"/api/packs/hots/{hero.get('stickerPack', 'stickers-v1.svg')}#{hero['id']}"
    return dict(provider='takt', provider_id=provider_id, kind='sticker', url=url, preview_url=url,
                title=f"{hero['ru']} · {hero['emotion']}", width=512, height=512)


def sticker_from_body(body):
    return sticker_media(body[len(STICKER_PREFIX):]) if body.startswith(STICKER_PREFIX) else None


def emoji_favorite(value):
    if not isinstance(value, str) or (value not in UNICODE_EMOJIS and value not in EMOJIS):
        return None
    return dict(provider='emoji', provider_id=value, kind='emoji', title=EMOJIS.get(value, value))
