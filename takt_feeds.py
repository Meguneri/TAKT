"""Opt-in source chats. Network work runs outside requests and SQLite transactions."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from hashlib import sha256
from html.parser import HTMLParser
from io import BytesIO
import json
from itertools import zip_longest
from pathlib import Path
import re
import threading
import time
from urllib.error import HTTPError
from urllib.parse import quote, urljoin, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import uuid
import warnings
import xml.etree.ElementTree as ET

from PIL import Image


FEEDS = {
    "news": {"key": "news", "title": "Новости", "avatar": "📰", "accent": "blue",
             "source_name": "Коммерсантъ", "source_url": "https://www.kommersant.ru/",
             "fetch_url": "https://www.kommersant.ru/rss/news.xml"},
    "memes": {"key": "memes", "title": "Мемы", "avatar": "😂", "accent": "coral",
              "source_name": "Пикабу", "source_url": "https://pikabu.ru/tag/Мемы",
              "fetch_url": "https://pikabu.ru/tag/Мемы"},
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS feed_poll_state (
    feed_key TEXT PRIMARY KEY,
    next_poll_at INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    etag TEXT,
    last_modified TEXT,
    last_success_at TEXT,
    last_error TEXT
);
CREATE TABLE IF NOT EXISTS feed_items (
    feed_key TEXT NOT NULL,
    item_key TEXT NOT NULL,
    source_url TEXT NOT NULL,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    published_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (feed_key, item_key),
    UNIQUE (feed_key, source_url)
);
"""
POLL_INTERVAL = 15 * 60
RETRY_INTERVAL = 5 * 60
LEASE_SECONDS = 120
MAX_ITEMS = 8
RSS_MAX_BYTES = 4 * 1024 * 1024
PAGE_MAX_BYTES = 2 * 1024 * 1024
IMAGE_MAX_BYTES = 8 * 1024 * 1024
MAX_IMAGES = 4


def timestamp() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def canonical_url(value: str, key: str, *, image: bool = False) -> str | None:
    try:
        parsed = urlsplit(str(value).strip())
        hostname = (parsed.hostname or "").lower()
        if parsed.scheme not in {"http", "https"} or parsed.username or parsed.password or parsed.port not in {None, 80, 443}:
            return None
        if image:
            allowed = (key == "memes" and bool(re.fullmatch(r"cs\d+\.pikabu\.ru", hostname)) and parsed.path.startswith("/s/")) or (
                key == "news" and hostname == "iv.kommersant.ru" and parsed.path.startswith("/Issues.photo2/")
                and bool(re.search(r"\.(?:jpe?g|png|webp|gif)$", parsed.path, re.I)))
        else:
            allowed = hostname in ({"kommersant.ru", "www.kommersant.ru"} if key == "news" else {"pikabu.ru", "www.pikabu.ru"})
        if not allowed:
            return None
        path = quote(parsed.path or "/", safe="/%:@+!$&'()*,-._~")
        query = quote(parsed.query, safe="=&%:/?@+-._~")
        return urlunsplit(("https", hostname, path, query, ""))
    except (ValueError, TypeError):
        return None


def canonical_article_url(value: str, key: str) -> str | None:
    url = canonical_url(value, key)
    if url:
        parsed = urlsplit(url)
        return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
    return None


class SafeRedirects(HTTPRedirectHandler):
    def __init__(self, key: str, image: bool):
        self.key, self.image = key, image

    def redirect_request(self, request, fp, code, msg, headers, newurl):
        target = canonical_url(newurl, self.key, image=self.image)
        if not target:
            raise ValueError("feed redirect outside source")
        return super().redirect_request(request, fp, code, msg, headers, target)


def fetch_bytes(url: str, key: str, limit: int, *, image: bool = False, headers: dict | None = None, timeout: float = 8) -> tuple[bytes, dict, int]:
    target = canonical_url(url, key, image=image)
    if not target:
        raise ValueError("feed URL outside source")
    request_headers = {"User-Agent": "Takt-RSS/1.0", "Accept-Encoding": "identity"}
    request_headers.update(headers or {})
    try:
        response = build_opener(SafeRedirects(key, image)).open(Request(target, headers=request_headers), timeout=max(.1, min(8, timeout)))
    except HTTPError as error:
        if error.code == 304:
            error.close()
            return b"", {}, 304
        raise
    with response:
        if response.headers.get("Content-Encoding", "identity").lower() not in {"", "identity"}:
            raise ValueError("unexpected feed compression")
        size = response.headers.get("Content-Length")
        if size and int(size) > limit:
            raise ValueError("feed response too large")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("feed response too large")
        return data, dict(response.headers.items()), response.status


def decode_document(data: bytes, headers: dict) -> str:
    content_type = next((value for key, value in headers.items() if key.lower() == "content-type"), "")
    declared = re.search(r"charset\s*=\s*[\"']?([\w-]+)", content_type, re.I)
    xml_encoding = re.search(br"<\?xml[^>]*encoding=[\"']([^\"']+)", data[:256], re.I)
    encoding = declared.group(1) if declared else xml_encoding.group(1).decode("ascii") if xml_encoding else "utf-8-sig"
    return data.decode(encoding).lstrip("\ufeff")


class DescriptionParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text, self.images, self.hidden = [], [], 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden += 1
        if self.hidden:
            return
        attributes = dict(attrs)
        if tag == "img" and attributes.get("src"):
            self.images.append(attributes["src"])
        if tag in {"p", "br", "div"}:
            self.text.append(" ")

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.text.append(data)


@dataclass(frozen=True)
class FeedItem:
    key: str
    url: str
    title: str
    description: str
    published_at: str
    images: tuple[str, ...] = ()


class NewsArticleParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.in_json, self.fragments, self.documents = False, [], []

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("type", "").lower() == "application/ld+json":
            self.in_json, self.fragments = True, []

    def handle_endtag(self, tag):
        if tag == "script" and self.in_json:
            self.documents.append("".join(self.fragments))
            self.in_json = False

    def handle_data(self, data):
        if self.in_json:
            self.fragments.append(data)


def parse_news_image(item: FeedItem, data: bytes, headers: dict) -> str | None:
    """Use the matching article's illustration, never publisher logos/social cards."""
    expected = re.fullmatch(r"/doc/(\d+)/?", urlsplit(item.url).path)
    if not expected:
        return None
    parser = NewsArticleParser()
    parser.feed(decode_document(data, headers))
    for document in parser.documents:
        try:
            value = json.loads(document)
        except (ValueError, TypeError):
            continue
        records = value if isinstance(value, list) else [value]
        for record in records[:128]:
            if not isinstance(record, dict):
                continue
            objects = record.get("@graph", [record])
            if not isinstance(objects, list):
                continue
            for article in objects[:128]:
                if not isinstance(article, dict):
                    continue
                kind = article.get("@type")
                if "NewsArticle" not in (kind if isinstance(kind, list) else [kind]):
                    continue
                identity = canonical_article_url(article.get("url") or article.get("@id") or "", "news")
                if not identity or urlsplit(identity).path.rstrip("/") != "/doc/" + expected.group(1):
                    continue
                images = article.get("image", [])
                if not isinstance(images, list):
                    images = [images]
                for image in images[:16]:
                    candidate = image.get("url") or image.get("contentUrl") if isinstance(image, dict) else image
                    if isinstance(candidate, str) and (url := canonical_url(candidate, "news", image=True)):
                        return url
    return None


def parse_rss(data: bytes, headers: dict, key: str, *, instant: datetime | None = None) -> list[FeedItem]:
    document = decode_document(data, headers)
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", document, re.I):
        raise ValueError("feed XML declarations are not allowed")
    root = ET.fromstring(document)
    if root.tag != "rss" or root.find("channel") is None:
        raise ValueError("source did not return RSS")
    now = instant or datetime.now(UTC)
    result, seen = [], set()
    for entry in root.findall("channel/item")[:1000]:
        url = canonical_article_url(entry.findtext("link", ""), key)
        title_parser, description_parser = DescriptionParser(), DescriptionParser()
        title_parser.feed(entry.findtext("title", ""))
        description_parser.feed(entry.findtext("description", ""))
        title = re.sub(r"\s+", " ", "".join(title_parser.text)).strip()[:500]
        if not url or not title or url in seen:
            continue
        try:
            published = parsedate_to_datetime(entry.findtext("pubDate", "")).astimezone(UTC)
        except (ValueError, TypeError, OverflowError):
            continue
        if published < now - timedelta(days=7) or published > now + timedelta(minutes=15):
            continue
        seen.add(url)
        images = tuple(dict.fromkeys(valid for candidate in description_parser.images
                                    if (valid := canonical_url(candidate, key, image=True))))[:MAX_IMAGES]
        identity = sha256(url.encode()).hexdigest()
        description = re.sub(r"\s+", " ", "".join(description_parser.text)).strip()[:1200]
        result.append(FeedItem(identity, url, title, description, published.isoformat(timespec="seconds"), images))
    return sorted(result, key=lambda item: (item.published_at, item.url), reverse=True)


class StoryParser(HTMLParser):
    """Only consider tags and safety markers inside the requested story article."""
    def __init__(self, story_id: str):
        super().__init__(convert_charrefs=True)
        self.story_id, self.depth, self.target_depth = story_id, 0, None
        self.found, self.tags, self.attributes, self.fragments = False, set(), {}, []
        self.in_config, self.config_text, self.configs = False, [], []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "script" and attributes.get("data-entry") == "initParams" and "app__config" in attributes.get("class", "").split():
            self.in_config, self.config_text = True, []
        if tag == "article":
            self.depth += 1
            if self.target_depth is None and attributes.get("data-story-id") == self.story_id and "story" in attributes.get("class", "").split():
                self.target_depth, self.found, self.attributes = self.depth, True, attributes
        if self.target_depth is not None:
            self.fragments.append(self.get_starttag_text())
            if tag == "a" and "tags__tag" in attributes.get("class", "").split() and attributes.get("data-tag"):
                self.tags.add(attributes["data-tag"].strip().casefold())

    def handle_endtag(self, tag):
        if tag == "script" and self.in_config:
            self.configs.append("".join(self.config_text))
            self.in_config = False
        if tag == "article":
            if self.depth == self.target_depth:
                self.target_depth = None
            self.depth = max(0, self.depth - 1)

    def handle_data(self, data):
        if self.in_config:
            self.config_text.append(data)
        if self.target_depth is not None:
            self.fragments.append(data)


def is_safe_meme(item: FeedItem, data: bytes, headers: dict) -> bool:
    story_id = re.search(r"_(\d+)(?:/)?$", urlsplit(item.url).path)
    if not story_id or not item.images:
        return False
    document = decode_document(data, headers)
    parser = StoryParser(story_id.group(1))
    parser.feed(document)
    if not parser.found or not parser.tags.intersection({"мем", "мемы"}):
        return False
    unsafe_tags = {"18+", "nsfw", "эротика", "порнография", "жесть", "клубничка"}
    if parser.tags.intersection(unsafe_tags):
        return False
    story_markup = " ".join(parser.fragments)
    if re.search(r"\bstory(?:__|_)(?:nsfw|adult)\b|data-(?:nsfw|adult)=[\"'](?:true|1)[\"']", story_markup, re.I):
        return False
    # The story page explicitly exposes this marker. Fail closed if the format changes.
    for raw_config in parser.configs:
        try:
            config = json.loads(raw_config)
        except (ValueError, TypeError):
            continue
        if (isinstance(config, dict) and config.get("pageName") == "story"
                and str(config.get("pageRecordID")) == story_id.group(1)
                and config.get("isNsfwStory") is False and config.get("isDeleted") is False
                and config.get("isNsfwRestrictedCountry", False) is False):
            return True
    return False


class MemeCandidatesParser(HTMLParser):
    """Read story cards; avatars, comments, navigation and advertisements are not images."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.depth, self.target_depth, self.card = 0, None, None
        self.in_title, self.cards = False, []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "article":
            self.depth += 1
            if (self.target_depth is None and "story" in attributes.get("class", "").split()
                    and re.fullmatch(r"\d+", attributes.get("data-story-id", ""))):
                self.target_depth = self.depth
                self.card = {"id": attributes["data-story-id"], "title": [], "url": "", "date": "", "images": []}
        if self.target_depth is None:
            return
        if tag == "a" and "story__title-link" in attributes.get("class", "").split():
            self.in_title = True
            self.card["url"] = attributes.get("href", "")
        if tag == "time" and attributes.get("datetime") and not self.card["date"]:
            self.card["date"] = attributes["datetime"]
        if tag == "img" and "story-image__image" in attributes.get("class", "").split():
            for name in ("data-large-image", "src", "data-src"):
                image = canonical_url(attributes.get(name, ""), "memes", image=True)
                if image:
                    self.card["images"].append(image)
                    break

    def handle_endtag(self, tag):
        if tag == "a":
            self.in_title = False
        if tag == "article":
            if self.depth == self.target_depth:
                self.cards.append(self.card)
                self.target_depth, self.card = None, None
            self.depth = max(0, self.depth - 1)

    def handle_data(self, data):
        if self.target_depth is not None and self.in_title:
            self.card["title"].append(data)


def parse_meme_candidates(data: bytes, headers: dict, *, instant: datetime | None = None) -> list[FeedItem]:
    parser = MemeCandidatesParser()
    parser.feed(decode_document(data, headers))
    if not parser.cards:
        raise ValueError("source did not return story cards")
    now, result, seen = instant or datetime.now(UTC), [], set()
    for card in parser.cards[:200]:
        url = canonical_article_url(urljoin(FEEDS["memes"]["source_url"], card["url"]), "memes")
        identity = re.search(r"_(\d+)(?:/)?$", urlsplit(url or "").path)
        title = re.sub(r"\s+", " ", "".join(card["title"])).strip()[:500]
        images = tuple(dict.fromkeys(card["images"]))[:MAX_IMAGES]
        if not url or not identity or identity.group(1) != card["id"] or not title or not images or url in seen:
            continue
        try:
            published = datetime.fromisoformat(card["date"].replace("Z", "+00:00"))
            if published.tzinfo is None:
                continue
            published = published.astimezone(UTC)
        except (ValueError, TypeError, OverflowError):
            continue
        if published < now - timedelta(days=7) or published > now + timedelta(minutes=15):
            continue
        seen.add(url)
        result.append(FeedItem(sha256(url.encode()).hexdigest(), url, title, "",
                               published.isoformat(timespec="seconds"), images))
    return sorted(result, key=lambda item: (item.published_at, item.url), reverse=True)[:24]


def validate_image(data: bytes) -> tuple[str, str, int, int]:
    if not data or len(data) > IMAGE_MAX_BYTES:
        raise ValueError("invalid feed image size")
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(BytesIO(data)) as image:
            formats = {"JPEG": ("image/jpeg", ".jpg"), "PNG": ("image/png", ".png"),
                       "WEBP": ("image/webp", ".webp"), "GIF": ("image/gif", ".gif")}
            if image.format not in formats:
                raise ValueError("unsupported feed image")
            width, height = image.size
            if min(width, height) < 1 or max(width, height) > 8192 or width * height > 24 * 1024 * 1024:
                raise ValueError("invalid feed image dimensions")
            image.verify()
            content_type, suffix = formats[image.format]
    return content_type, suffix, width, height


def ensure_feeds(connection) -> None:
    ready = connection.execute("SELECT COUNT(*) FROM chats c JOIN feed_poll_state p ON p.feed_key=c.feed_key JOIN users u ON u.platform_user_id='takt:feed:' || c.feed_key JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=u.id AND cm.role='admin' WHERE c.feed_key IN ('news','memes')").fetchone()[0]
    if ready == len(FEEDS):
        return
    now = timestamp()
    for key, feed in FEEDS.items():
        platform_id = "takt:feed:" + key
        bot = connection.execute("SELECT id FROM users WHERE platform_user_id = ?", (platform_id,)).fetchone()
        if bot is None:
            username = "takt_feed_" + key
            if connection.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                username += "_" + uuid.uuid4().hex[:6]
            connection.execute("INSERT OR IGNORE INTO users(username,display_name,avatar,platform_user_id,bio,created_at) VALUES(?,?,?,?,?,?)",
                               (username, feed["source_name"], feed["avatar"], platform_id, "Автоматическая лента Такта", now))
            bot = connection.execute("SELECT id FROM users WHERE platform_user_id = ?", (platform_id,)).fetchone()
        connection.execute("INSERT OR IGNORE INTO chats(title,kind,avatar,accent,feed_key,created_at) VALUES(?,'group',?,?,?,?)",
                           (feed["title"], feed["avatar"], feed["accent"], key, now))
        chat = connection.execute("SELECT id FROM chats WHERE feed_key = ?", (key,)).fetchone()
        connection.execute("INSERT OR IGNORE INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'admin',?)", (chat["id"], bot["id"], now))
        connection.execute("INSERT OR IGNORE INTO feed_poll_state(feed_key) VALUES(?)", (key,))


def catalog(connection, user_id: int) -> list[dict]:
    ensure_feeds(connection)
    rows = connection.execute("SELECT c.id,c.feed_key,cm.trashed_at,cm.removed_at,cm.user_id FROM chats c LEFT JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=? WHERE c.feed_key IS NOT NULL", (user_id,)).fetchall()
    by_key = {row["feed_key"]: row for row in rows}
    return [dict({name: value for name, value in feed.items() if name != "fetch_url"}, chat_id=by_key[key]["id"],
                 subscribed=bool(by_key[key]["user_id"] and not by_key[key]["trashed_at"] and not by_key[key]["removed_at"]))
            for key, feed in FEEDS.items()]


def subscribe(connection, key: str, user_id: int) -> int:
    ensure_feeds(connection)
    chat_id = int(connection.execute("SELECT id FROM chats WHERE feed_key=?", (key,)).fetchone()["id"])
    member = connection.execute("SELECT trashed_at,removed_at FROM chat_members WHERE chat_id=? AND user_id=?", (chat_id, user_id)).fetchone()
    if member is not None and not member["trashed_at"] and not member["removed_at"]:
        return chat_id
    now = timestamp()
    connection.execute("INSERT INTO chat_members(chat_id,user_id,role,joined_at,trashed_at,removed_at) VALUES(?,?,'member',?,NULL,NULL) ON CONFLICT(chat_id,user_id) DO UPDATE SET role='member',trashed_at=NULL,removed_at=NULL", (chat_id, user_id, now))
    connection.execute("INSERT OR IGNORE INTO chat_notification_settings(user_id,chat_id,mode,updated_at) VALUES(?,?,'muted',?)", (user_id, chat_id, now))
    connection.execute("INSERT OR IGNORE INTO chat_read_state(user_id,chat_id,last_read_message_id,updated_at) VALUES(?,?,(SELECT COALESCE(MAX(id),0) FROM messages WHERE chat_id=?),?)", (user_id, chat_id, chat_id, now))
    return chat_id


def body_for(item: FeedItem, key: str) -> str:
    description = "\n\n" + item.description if item.description and item.description != item.title else ""
    return item.title + description + "\n\nИсточник: " + FEEDS[key]["source_name"] + "\n" + item.url


def poll_feed(application, key: str, get_connection, notify, *, fetcher=fetch_bytes, instant: int | None = None, notify_update=None) -> int:
    now = int(time.time()) if instant is None else instant
    token = uuid.uuid4().hex
    with application.app_context():
        connection = get_connection()
        ensure_feeds(connection)
        lease = connection.execute("UPDATE feed_poll_state SET lease_until=?,lease_token=? WHERE feed_key=? AND next_poll_at<=? AND lease_until<=? RETURNING *", (now + LEASE_SECONDS, token, key, now, now)).fetchone()
        connection.commit()
        if lease is None:
            return 0
        chat = connection.execute("SELECT id FROM chats WHERE feed_key=?", (key,)).fetchone()
        bot = connection.execute("SELECT id FROM users WHERE platform_user_id=?", ("takt:feed:" + key,)).fetchone()
        since = (datetime.now(UTC) - timedelta(days=7)).isoformat(timespec="seconds")
        existing = {row["source_url"] for row in connection.execute("SELECT source_url FROM feed_items WHERE feed_key=? AND published_at>=?", (key, since))}
        backfill = []
        if key == "news":
            eligible = """SELECT i.item_key,i.source_url,i.published_at,i.message_id
                FROM feed_items i JOIN messages m ON m.id=i.message_id
                WHERE i.feed_key='news' AND i.published_at>=? AND m.chat_id=? AND m.sender_id=?
                  AND m.deleted_at IS NULL AND m.attachment_id IS NULL
                  AND NOT EXISTS(SELECT 1 FROM message_attachments ma WHERE ma.message_id=m.id)"""
            cursor = application.extensions.get("news_backfill_cursor", 0)
            parameters = (since, chat["id"], bot["id"], cursor)
            rows = connection.execute(eligible + " AND m.id>? ORDER BY m.id ASC LIMIT ?",
                                      (*parameters, MAX_ITEMS)).fetchall()
            if len(rows) < MAX_ITEMS:
                rows += connection.execute(eligible + " AND m.id<=? ORDER BY m.id ASC LIMIT ?",
                                           (*parameters, MAX_ITEMS - len(rows))).fetchall()
            backfill = [(FeedItem(row["item_key"], row["source_url"], "", "", row["published_at"]), row["message_id"]) for row in rows]
    imported, enriched, examined, metadata = [], [], [], {}
    try:
        conditional = {}
        if lease["etag"]:
            conditional["If-None-Match"] = lease["etag"]
        if lease["last_modified"]:
            conditional["If-Modified-Since"] = lease["last_modified"]
        started = time.monotonic()
        data, metadata, status = fetcher(FEEDS[key]["fetch_url"], key, RSS_MAX_BYTES if key == "news" else PAGE_MAX_BYTES, headers=conditional)
        items = [] if status == 304 else parse_rss(data, metadata, key) if key == "news" else parse_meme_candidates(data, metadata)
        if key == "news":
            fresh = [item for item in items[:MAX_ITEMS] if item.url not in existing]
            # Share eight article reads between new posts and existing text-only
            # posts. A 304 RSS response must not prevent additive illustration.
            candidates = [item for pair in zip_longest(fresh, [item for item, _ in backfill]) for item in pair if item is not None][:MAX_ITEMS]
            backfill_ids = {item.url: message_id for item, message_id in backfill}
            illustration = {}
            for item in candidates:
                try:
                    remaining = 75 - (time.monotonic() - started)
                    if remaining <= 0:
                        break
                    # Advance only attempted backfill reads: fresh posts share the
                    # budget, and repeatedly checking the latest briefs starves
                    # older articles that contain a genuine source photograph.
                    if item.url in backfill_ids:
                        application.extensions["news_backfill_cursor"] = backfill_ids[item.url]
                    page, page_headers, page_status = fetcher(item.url, key, PAGE_MAX_BYTES, timeout=min(8, remaining))
                    image_url = parse_news_image(item, page, page_headers) if page_status == 200 else None
                    remaining = 75 - (time.monotonic() - started)
                    if not image_url or remaining <= 0:
                        continue
                    image_data, _, _ = fetcher(image_url, key, IMAGE_MAX_BYTES, image=True, timeout=min(8, remaining))
                    content_type, suffix, width, height = validate_image(image_data)
                    illustration[item.url] = [(image_data, content_type, suffix, width, height)]
                except Exception as error:
                    # An optional picture must never suppress a valid RSS post.
                    application.logger.warning("feed_news_image_unavailable error_type=%s", type(error).__name__)
            imported = [(item, illustration.get(item.url, [])) for item in fresh]
            examined = fresh
            enriched = [(item, illustration[item.url], message_id) for item, message_id in backfill if item.url in illustration]
        else:
            items = [item for item in items if item.images][:24]
            for item in items:
                if item.url in existing:
                    continue
                if len(imported) >= MAX_ITEMS or time.monotonic() - started > 75:
                    break
                page, page_headers, _ = fetcher(item.url, key, PAGE_MAX_BYTES)
                if not is_safe_meme(item, page, page_headers):
                    examined.append(item)
                    continue
                images = []
                for image_url in item.images:
                    image_data, _, _ = fetcher(image_url, key, IMAGE_MAX_BYTES, image=True)
                    content_type, suffix, width, height = validate_image(image_data)
                    images.append((image_data, content_type, suffix, width, height))
                if key == "memes" and not images:
                    continue
                imported.append((item, images))
                examined.append(item)
        # Insert in publication order so the latest article remains the chat preview.
        with application.app_context():
            connection = get_connection()
            connection.execute("BEGIN IMMEDIATE")
            owned = connection.execute("SELECT 1 FROM feed_poll_state WHERE feed_key=? AND lease_token=? AND lease_until>?", (key, token, int(time.time()))).fetchone()
            if not owned:
                connection.rollback()
                return 0
            def store_images(item, images):
                client_id = "feed:" + key + ":" + item.key
                attachment_ids = []
                for position, (image_data, content_type, suffix, width, height) in enumerate(images):
                    storage_key = "feed-" + sha256((key + item.key + str(position)).encode()).hexdigest() + suffix
                    target = Path(application.config["UPLOAD_FOLDER"]) / storage_key
                    connection.execute("INSERT OR IGNORE INTO attachment_storage_reservations(storage_key,user_id,size,created_at) VALUES(?,?,?,?)", (storage_key, bot["id"], len(image_data), timestamp()))
                    # Unique import keys and the lease make the atomic replacement a retry-safe write.
                    staging = target.with_name("." + target.name + "." + token + ".feed")
                    try:
                        staging.write_bytes(image_data)
                        staging.replace(target)
                    finally:
                        staging.unlink(missing_ok=True)
                    name = FEEDS[key]["title"] + " " + item.key[:12] + suffix
                    connection.execute("INSERT OR IGNORE INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,width,height,kind,client_id,created_at) VALUES(?,?,?,?,?,?,?,?,'file',?,?)", (chat["id"], bot["id"], storage_key, name, content_type, len(image_data), width, height, client_id + ":" + str(position), item.published_at))
                    attachment_ids.append(int(connection.execute("SELECT id FROM attachments WHERE storage_key=?", (storage_key,)).fetchone()["id"]))
                return attachment_ids
            published = 0
            for item, images in reversed(imported):
                client_id = "feed:" + key + ":" + item.key
                if connection.execute("SELECT 1 FROM feed_items WHERE feed_key=? AND source_url=?", (key, item.url)).fetchone():
                    continue
                attachment_ids = store_images(item, images)
                cursor = connection.execute("INSERT OR IGNORE INTO messages(chat_id,sender_id,body,kind,attachment_id,client_id,created_at) VALUES(?,?,?,'text',?,?,?)", (chat["id"], bot["id"], body_for(item, key), attachment_ids[0] if attachment_ids else None, client_id, item.published_at))
                message_id = int(connection.execute("SELECT id FROM messages WHERE sender_id=? AND client_id=?", (bot["id"], client_id)).fetchone()["id"])
                for position, attachment_id in enumerate(attachment_ids):
                    connection.execute("INSERT OR IGNORE INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,?)", (message_id, attachment_id, position))
                connection.execute("INSERT OR IGNORE INTO feed_items(feed_key,item_key,source_url,message_id,published_at,created_at) VALUES(?,?,?,?,?,?)", (key, item.key, item.url, message_id, item.published_at, timestamp()))
                if cursor.rowcount:
                    notify(connection, int(chat["id"]), message_id, int(bot["id"]), item.published_at)
                    published += 1
            for item, images, message_id in enriched:
                writable = connection.execute("""SELECT 1 FROM messages m WHERE m.id=? AND m.chat_id=?
                    AND m.sender_id=? AND m.deleted_at IS NULL AND m.attachment_id IS NULL
                    AND NOT EXISTS(SELECT 1 FROM message_attachments ma WHERE ma.message_id=m.id)""",
                    (message_id, chat["id"], bot["id"])).fetchone()
                if not writable:
                    continue
                attachment_ids = store_images(item, images)
                connection.execute("UPDATE messages SET attachment_id=? WHERE id=?", (attachment_ids[0], message_id))
                for position, attachment_id in enumerate(attachment_ids):
                    connection.execute("INSERT OR IGNORE INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,?)", (message_id, attachment_id, position))
                if notify_update is not None:
                    notify_update(connection, int(chat["id"]), int(message_id))
            for item in examined:
                connection.execute("INSERT OR IGNORE INTO feed_items(feed_key,item_key,source_url,published_at,created_at) VALUES(?,?,?,?,?)", (key, item.key, item.url, item.published_at, timestamp()))
            metadata_lower = {name.lower(): value for name, value in metadata.items()}
            connection.execute("UPDATE feed_poll_state SET next_poll_at=?,lease_until=0,lease_token=NULL,etag=COALESCE(?,etag),last_modified=COALESCE(?,last_modified),last_success_at=?,last_error=NULL WHERE feed_key=? AND lease_token=?", (now + POLL_INTERVAL, metadata_lower.get("etag"), metadata_lower.get("last-modified"), timestamp(), key, token))
            connection.commit()
            return published
    except Exception as error:
        with application.app_context():
            connection = get_connection()
            connection.execute("UPDATE feed_poll_state SET next_poll_at=?,lease_until=0,lease_token=NULL,last_error=? WHERE feed_key=? AND lease_token=?", (now + RETRY_INTERVAL, type(error).__name__[:80], key, token))
            connection.commit()
        application.logger.warning("feed_poll_failed feed=%s error_type=%s", key, type(error).__name__)
        return 0


def start_poller(application, get_connection, notify, *, notify_update=None) -> None:
    if not application.config["FEEDS_ENABLED"] or not application.config["FEEDS_POLLING_ENABLED"]:
        return
    lock = application.extensions["feed_poller_start_lock"]
    with lock:
        if "feed_poller_thread" in application.extensions:
            return
        stop = threading.Event()
        application.extensions["feed_poller_stop"] = stop

        def run():
            while not stop.is_set():
                for key in FEEDS:
                    if stop.is_set():
                        break
                    try:
                        poll_feed(application, key, get_connection, notify, notify_update=notify_update)
                    except Exception as error:
                        application.logger.warning("feed_poller_failed feed=%s error_type=%s", key, type(error).__name__)
                stop.wait(30)

        thread = threading.Thread(target=run, name="takt-feed-poller", daemon=True)
        application.extensions["feed_poller_thread"] = thread
        thread.start()
