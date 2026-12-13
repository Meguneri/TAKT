"""Portable message text, quotes, previews and provider media shared by Flask endpoints."""
from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import takt_hero_packs

MESSAGE_TEXT_MAX_CHARACTERS = 12000
CALL_EVENT_PREFIX = "__TAKT_CALL__:"
BLOCK_EVENT_PREFIX = "__TAKT_BLOCK__:"
PROVIDER_MEDIA_PREFIX = "__TAKT_GIPHY__:1:"
PROVIDER_MEDIA_V2_PREFIX = "__TAKT_GIPHY__:2:"

# IANA IDN root-zone snapshot 2026-09-30, shared with the client/Worker.
MESSAGE_IDN_ZONES = frozenset(json.loads(
    (Path(__file__).resolve().parent / 'static/data/message-idn-zones.json').read_text(encoding='utf-8')
))


_FORMATTING_TOKEN = re.compile(r"[\\\[*_~|`>\n]|https?://|mailto:|:(?:hots|takt)_", re.I)
_LINK_PATTERN = re.compile(r'''https?://[^\s<>{}"'«»“”‘’]+|(?:[^\W_](?:[^\W_]|-){0,61}[^\W_]\.|[^\W_]\.)+(?:xn--[a-z0-9-]{2,59}|[^\W\d_]{2,24})(?::\d{1,5})?(?:[/?#][^\s<>{}"'«»“”‘’]*)?''', re.I)
_FILE_EXTENSIONS = frozenset("txt pdf doc docx xls xlsx csv json xml yaml yml png jpg jpeg gif webp svg mp3 mp4 zip rar apk exe mjs js ts css html md log py".split())


def conceal_message_spoilers(value: str) -> str:
    """Hide complete spoiler spans before clipping a preview; keep code literal."""
    return re.sub(r"```[\s\S]*?```|`[^`]*`|\\[\s\S]|https?://[^\s<>]+|\|\|[\s\S]+?\|\|",
                  lambda match: "Скрытый текст" if match[0].startswith("||") else match[0], str(value or ""))


def visible_message_text(value: str, depth: int = 0) -> str:
    """The editor's portable formatting, as visible text, for excerpt validation."""
    text, result, index = str(value or ""), [], 0
    if depth >= 6:
        return text
    while index < len(text):
        token = _FORMATTING_TOKEN.search(text, index)
        if token is None:
            result.append(text[index:]); break
        if token.start() > index:
            result.append(text[index:token.start()])
            index = token.start()
        rest = text[index:]
        if rest[0] == "\\" and len(rest) > 1 and rest[1] in "[]\\*_~|`>":
            result.append(rest[1]); index += 2; continue
        atom = re.match(r":(?:hots|takt)_[a-z]+_[a-z]+:|(?:https?://|mailto:)[^\s<>]+", rest, re.I)
        if atom:
            result.append(atom[0]); index += len(atom[0]); continue
        if rest.startswith("***"):
            end = text.find("***", index + 3)
            if end > index + 3:
                result.append(visible_message_text(text[index + 3:end], depth + 1)); index = end + 3; continue
        if rest[0] == "`":
            fence = re.match(r"`+", rest)[0]; end = text.find(fence, index + len(fence))
            while end >= 0 and ((end and text[end - 1] == "`") or text[end + len(fence):end + len(fence) + 1] == "`"):
                end = text.find(fence, end + len(fence))
            if end > index + len(fence):
                body = text[index + len(fence):end]
                if len(fence) >= 3 and (body.startswith("\n") or len(fence) == 3):
                    body = re.sub(r"^\n|\n$", "", body)
                elif body.startswith(" ") and body.endswith(" ") and body.strip(" "):
                    body = body[1:-1]
                result.append(body); index = end + len(fence); continue
            result.append(fence); index += len(fence); continue
        if (index == 0 or text[index - 1] == "\n") and rest.startswith("> "):
            quote = re.match(r"> [^\n]*(?:\n> [^\n]*)*", rest)[0]
            result.append(visible_message_text(re.sub(r"^> ", "", quote, flags=re.M), depth + 1)); index += len(quote); continue
        if rest[0] == "[":
            link = re.match(r"\[((?:\\.|[^\]])+)\]\(([^\s)]+)\)", rest)
            if link:
                try:
                    url = urlsplit(link[2]); safe = url.scheme in ("http", "https") and url.hostname and not url.username and not url.password
                except ValueError:
                    safe = False
                result.append(visible_message_text(re.sub(r"\\([\[\]\\])", r"\1", link[1]), depth + 1) if safe else link[0])
                index += len(link[0]); continue
        matched = False
        for mark in ("**", "__", "~~", "||", "*"):
            if not rest.startswith(mark): continue
            end = text.find(mark, index + len(mark))
            while end >= 0:
                slashes, before = 0, end - 1
                while before >= 0 and text[before] == "\\": slashes += 1; before -= 1
                if slashes % 2 or (mark == "*" and ((end and text[end - 1] == "*") or text[end + 1:end + 2] == "*")):
                    end = text.find(mark, end + 1); continue
                if mark == "**" and text[end + 2:end + 3] == "*": end += 1
                break
            if end <= index + len(mark): continue
            result.append(visible_message_text(text[index + len(mark):end], depth + 1)); index = end + len(mark); matched = True; break
        if not matched:
            result.append(text[index]); index += 1
    return "".join(result)


def reply_quote_matches(source: str, quote: str) -> bool:
    if quote in source:
        return True
    visible = visible_message_text(quote)
    return bool(visible) and visible in visible_message_text(source)


def message_preview_slice(value: str, limit: int = 240) -> str:
    value = str(value or "")
    return (conceal_message_spoilers(value) if len(value) > limit else value)[:limit]


def message_links(body: str | None) -> list[str]:
    """Detect the same web-link text as the clients; shared fixtures guard parity."""
    value = str(body or "")
    if "." not in value and "http" not in value.lower():
        return []
    links = []
    for match in _LINK_PATTERN.finditer(value):
        before, after = value[:match.start()], value[match.end():match.end() + 1]
        if re.search(r"[\w@./\\\-]$", before) or re.search(r"[a-z][a-z0-9+.-]*:$", before, re.I) or re.match(r"[\w\-]", after) or (before and unicodedata.category(before[-1]) == 'Cf') or (after and unicodedata.category(after) == 'Cf'):
            continue
        text = match[0]
        while text:
            last = text[-1]
            opener = {')': '(', ']': '['}.get(last)
            if last not in ',.!?;:…' and not (opener and text.count(last) > text.count(opener)):
                break
            text = text[:-1]
        explicit = bool(re.match(r"https?://", text, re.I))
        try:
            if any(unicodedata.category(character) in ('Cc', 'Cf') for character in text):
                continue
            parsed = urlsplit(text if explicit else f"https://{text}")
            host, port = parsed.hostname, parsed.port
            if not host or parsed.username or parsed.password or parsed.scheme not in ('http', 'https'):
                continue
            ascii_host = host.encode('idna').decode('ascii').lower()
            zone = ascii_host.rsplit('.', 1)[-1]
            if not explicit and zone.startswith('xn--') and zone not in MESSAGE_IDN_ZONES:
                continue
            # Match client intent detection for ambiguous Cyrillic «Название.Ком».
            if (not explicit and zone == 'xn--j1aef' and not text.isascii()
                    and not text.lower().startswith('www.') and not re.search(r'[:/?#]', text)):
                continue
            if not explicit and not text.lower().startswith('www.') and host.rsplit('.', 1)[-1].lower() in _FILE_EXTENSIONS:
                continue
        except (ValueError, UnicodeError):
            continue
        links.append(text)
    return links


def valid_giphy_url(value: object) -> str | None:
    media_url = str(value or "").strip()
    if not media_url or len(media_url) > 3000:
        return None
    try:
        parsed = urlsplit(media_url)
    except (ValueError, TypeError):
        return None
    hostname = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not (hostname == "giphy.com" or hostname.endswith(".giphy.com")):
        return None
    return media_url


def provider_media_from_body(body: str) -> dict[str, Any] | None:
    value = str(body or "")
    if value.startswith(takt_hero_packs.STICKER_PREFIX):
        return takt_hero_packs.sticker_from_body(value)
    preview_url: str | None = None
    title = ""
    width: int | None = None
    height: int | None = None
    if value.startswith(PROVIDER_MEDIA_V2_PREFIX):
        try:
            payload = json.loads(value[len(PROVIDER_MEDIA_V2_PREFIX):])
        except (json.JSONDecodeError, TypeError):
            return None
        if not isinstance(payload, dict):
            return None
        kind = str(payload.get("kind", ""))
        provider_id = str(payload.get("provider_id", ""))
        media_url = str(payload.get("url", ""))
        preview_url = valid_giphy_url(payload.get("preview_url"))
        if payload.get("preview_url") and preview_url is None:
            return None
        title = str(payload.get("title", "")).strip()[:160]
        for key in ("width", "height"):
            raw_dimension = payload.get(key)
            if raw_dimension is None:
                continue
            if isinstance(raw_dimension, bool):
                return None
            try:
                dimension = int(raw_dimension)
            except (TypeError, ValueError):
                return None
            try:
                exact_dimension = float(raw_dimension) == dimension
            except (TypeError, ValueError):
                exact_dimension = False
            if not exact_dimension or dimension < 1 or dimension > 8192:
                return None
            if key == "width":
                width = dimension
            else:
                height = dimension
    elif value.startswith(PROVIDER_MEDIA_PREFIX):
        try:
            kind, provider_id, media_url = value[len(PROVIDER_MEDIA_PREFIX):].split(":", 2)
        except (ValueError, TypeError):
            return None
    else:
        return None
    if kind not in {"gif", "sticker"}:
        return None
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", provider_id):
        return None
    media_url = valid_giphy_url(media_url)
    if media_url is None:
        return None
    return {
        "provider": "giphy", "provider_id": provider_id, "kind": kind, "url": media_url,
        "preview_url": preview_url or media_url, "title": title, "width": width, "height": height,
    }


def provider_media_body(
    kind: str, provider_id: str, media_url: str, preview_url: object = None,
    title: object = "", width: object = None, height: object = None,
) -> str | None:
    candidate = PROVIDER_MEDIA_V2_PREFIX + json.dumps({
        "kind": kind,
        "provider_id": provider_id,
        "url": media_url,
        "preview_url": preview_url or media_url,
        "title": str(title or "").strip()[:160],
        "width": width,
        "height": height,
    }, ensure_ascii=False, separators=(",", ":"))
    return candidate if provider_media_from_body(candidate) else None


def call_event_label(body: str) -> str | None:
    if not body.startswith(CALL_EVENT_PREFIX):
        return None
    return "Пропущенный видеозвонок" if body.endswith(":video") else "Пропущенный звонок"


def block_event_label(body: str, user_id: int | None = None) -> str | None:
    if not body.startswith(BLOCK_EVENT_PREFIX):
        return None
    parts = body.split(":")
    try:
        blocker_id = int(parts[1])
        action = parts[2]
    except (IndexError, ValueError):
        return "Изменена блокировка пользователя"
    mine = user_id is not None and blocker_id == user_id
    if action == "unblocked":
        return "Вы разблокировали пользователя" if mine else "Пользователь разблокировал вас"
    return "Вы заблокировали пользователя" if mine else "Пользователь заблокировал вас"


def system_event_label(body: str, user_id: int | None = None) -> str | None:
    return call_event_label(body) or block_event_label(body, user_id)
