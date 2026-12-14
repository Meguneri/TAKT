from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
import json
import threading
import time
from urllib.request import Request
from xml.sax.saxutils import escape

from PIL import Image
import pytest

import app as app_module
import takt_feeds


def make_app(tmp_path, **overrides):
    return app_module.create_app({
        "TESTING": True, "DATABASE": str(tmp_path / "feeds.sqlite3"),
        "UPLOAD_FOLDER": str(tmp_path / "uploads"), "BACKUP_FOLDER": str(tmp_path / "backups"),
        "SECRET_KEY": "test-feeds", "FEEDS_ENABLED": True, "FEEDS_POLLING_ENABLED": False,
        **overrides,
    })


def login(client, *, feeds=True):
    if feeds:
        client.environ_base["HTTP_X_TAKT_FEATURES"] = "feeds-v1"
    else:
        client.environ_base.pop("HTTP_X_TAKT_FEATURES", None)
    response = client.post("/api/auth/demo")
    assert response.status_code == 200
    return {"X-CSRF-Token": response.get_json()["csrf_token"]}


def rss(entries, encoding="utf-8"):
    items = []
    for entry in entries:
        date = entry.get("date", datetime.now(UTC) - timedelta(minutes=entry.get("age", 0)))
        items.append("<item><title>" + escape(entry["title"]) + "</title><link>" + escape(entry["url"])
                     + "</link><guid>" + escape(entry.get("guid", entry["url"])) + "</guid><pubDate>"
                     + format_datetime(date) + "</pubDate><description><![CDATA[" + entry.get("description", "")
                     + "]]></description></item>")
    return ('<?xml version="1.0" encoding="' + encoding + '"?><rss version="2.0"><channel>'
            + "".join(items) + "</channel></rss>").encode(encoding)


def story(story_id="14403450", tags=("Мемы",), nsfw=False, **config_overrides):
    config = {"pageName": "story", "pageRecordID": story_id, "isNsfwStory": nsfw,
              "isDeleted": False, "isNsfwRestrictedCountry": False, **config_overrides}
    markup = '<article class="story" data-story-id="' + story_id + '">'
    markup += "".join('<a class="tags__tag" data-tag="' + tag + '">' + tag + "</a>" for tag in tags)
    markup += '</article><script class="app__config" data-entry="initParams" type="application/json">'
    markup += json.dumps(config, ensure_ascii=False) + "</script>"
    return markup.encode("cp1251")


def tag_page(entries, encoding="windows-1251"):
    cards = []
    for entry in entries:
        story_id = entry.get("story_id", entry["url"].rsplit("_", 1)[-1].split("?", 1)[0])
        date = entry.get("date", datetime.now(UTC) - timedelta(minutes=entry.get("age", 0)))
        image = entry.get("image", "https://cs5.pikabu.ru/s/2026/10/08/image.jpg")
        cards.append('<article class="story" data-story-id="' + story_id + '"><a class="story__title-link" href="'
                     + escape(entry["url"], {'"': '&quot;'}) + '"><span>' + escape(entry["title"]) + '</span></a><time datetime="'
                     + date.isoformat() + '"></time><img class="story-image__image" data-large-image="'
                     + image + '" src="https://cs5.pikabu.ru/s/thumbnail.jpg"></article>')
    return ('<html><nav><img src="https://cs5.pikabu.ru/s/avatar.jpg"></nav>' + "".join(cards) + '</html>').encode(encoding)


def meme_item(story_id="14403450"):
    url = "https://pikabu.ru/story/zhiza_" + story_id
    return takt_feeds.FeedItem("identity", url, "Жиза", "", datetime.now(UTC).isoformat(),
                              ("https://cs5.pikabu.ru/s/2026/10/08/image.jpg",))


def reset_poll(application, key):
    with application.app_context():
        db = app_module.get_db()
        db.execute("UPDATE feed_poll_state SET next_poll_at=0,lease_until=0 WHERE feed_key=?", (key,))
        db.commit()


def test_catalog_is_opt_in_and_subscription_preserves_preferences(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    initial = client.get("/api/state").get_json()
    assert any(chat["saved"] for chat in initial["chats"])
    assert any(chat["test_companion"] for chat in initial["chats"])
    assert all(not chat.get("feed_key") for chat in initial["chats"])
    assert [feed["key"] for feed in initial["feeds"]] == ["news", "memes"]
    assert not any(feed["subscribed"] for feed in initial["feeds"])
    assert client.get("/api/users?q=takt_feed").get_json()["users"] == []
    assert client.post("/api/feeds/news/subscribe").status_code == 403
    response = client.post("/api/feeds/news/subscribe", headers=headers, json={})
    assert response.status_code == 200
    chat = response.get_json()["chat"]
    assert chat["feed_key"] == "news" and chat["read_only"] is True
    assert chat["source_name"] == "Коммерсантъ"
    assert chat["source_url"] == "https://www.kommersant.ru/"
    user_id = initial["current_user"]["id"]
    with application.app_context():
        db = app_module.get_db()
        preference = db.execute("SELECT mode FROM chat_notification_settings WHERE user_id=? AND chat_id=?", (user_id, chat["id"])).fetchone()
        assert preference["mode"] == "muted"
        db.execute("UPDATE chat_notification_settings SET mode='all' WHERE user_id=? AND chat_id=?", (user_id, chat["id"]))
        db.commit()
    assert client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"] == chat["id"]
    assert client.get("/api/state").get_json()["feeds"][0]["subscribed"] is True
    with application.app_context():
        db = app_module.get_db()
        assert db.execute("SELECT mode FROM chat_notification_settings WHERE user_id=? AND chat_id=?", (user_id, chat["id"])).fetchone()["mode"] == "all"
        assert db.execute("SELECT COUNT(*) FROM chats WHERE feed_key IS NOT NULL").fetchone()[0] == 2
    assert client.post("/api/feeds/unknown/subscribe", headers=headers).status_code == 404


def test_news_import_is_bounded_deduplicated_and_does_not_import_an_archive(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    chat_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    entries = [{"title": "Новость " + str(number), "url": "https://www.kommersant.ru/doc/" + str(number),
                "age": number, "description": "<p>Краткое описание @alexey</p>"} for number in range(15)]
    payload = rss(entries)
    fetched = []

    def fetch(url, key, limit, **options):
        fetched.append((url, options))
        return payload, {"Content-Type": "text/xml; charset=utf-8", "ETag": '"sample"'}, 200

    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 8
    reset_poll(application, "news")
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 0
    assert [options for url, options in fetched if "/rss/" in url][-1]["headers"]["If-None-Match"] == '"sample"'
    response = client.get(f"/api/chats/{chat_id}/messages").get_json()
    assert response["chat"]["read_only"] is True
    assert len(response["messages"]) == 8
    assert response["messages"][-1]["body"].startswith("Новость 0\n\nКраткое описание")
    assert "Источник: Коммерсантъ\nhttps://www.kommersant.ru/doc/0" in response["messages"][-1]["body"]
    assert all(not message["mine"] for message in response["messages"])
    assert all(item["title"] != "Новости" for item in client.get("/api/state").get_json()["inbox"])


def news_article(doc_id, images=(), **extra):
    data = {"@type": "NewsArticle", "url": f"https://www.kommersant.ru/doc/{doc_id}#article-text-{doc_id}",
            "image": [{"@type": "ImageObject", "url": image} for image in images], **extra}
    return ('<html><script type="application/ld+json">' + json.dumps(data)
            + '</script></html>').encode()


def test_news_illustration_comes_only_from_the_matching_article_image():
    url = "https://iv.kommersant.ru/Issues.photo2/NEWS/2026/10/09/KMO_090981_22915_1_t257_170241.jpg"
    item = takt_feeds.FeedItem("news", "https://www.kommersant.ru/doc/9023161", "Заголовок", "", takt_feeds.timestamp())
    logo = {"@type": "ImageObject", "url": "https://iv.kommersant.ru/ContentFlex/images/logo.png"}
    assert takt_feeds.parse_news_image(item, news_article("9023161", (url,), publisher={"logo": logo}), {}) == url
    assert takt_feeds.parse_news_image(item, news_article("9023162", (url,)), {}) is None
    assert takt_feeds.parse_news_image(item, news_article("9023161", publisher={"logo": logo}), {}) is None
    for rejected in ("https://iv.kommersant.ru/SocialPics/9023161_49_0_hash",
                     "https://iv.kommersant.ru/CorpImages/Authors/avatar.jpg",
                     "https://iv.kommersant.ru.evil.test/Issues.photo2/photo.jpg",
                     "https://127.0.0.1/Issues.photo2/photo.jpg"):
        assert takt_feeds.parse_news_image(item, news_article("9023161", (rejected,)), {}) is None
    assert takt_feeds.canonical_url(url, "news", image=True) == url
    with pytest.raises(ValueError):
        takt_feeds.SafeRedirects("news", True).redirect_request(Request(url), None, 302, "Found", {}, "https://evil.test/photo.jpg")


def test_news_backfills_illustration_after_rss_304_without_resending_or_changing_history(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    url = "https://iv.kommersant.ru/Issues.photo2/NEWS/2026/10/09/lead.jpg"
    payload = rss([{"title": "Новость", "url": "https://www.kommersant.ru/doc/9023161", "description": "Краткое описание"}])
    stream = BytesIO()
    Image.new("RGB", (19, 13), (120, 45, 200)).save(stream, format="JPEG")
    original = stream.getvalue()
    illustrated, notifications, updates, requests = False, [], [], []
    def fetch(request_url, key, limit, **options):
        requests.append(request_url)
        if "/rss/" in request_url:
            return (b"", {}, 304) if illustrated else (payload, {"ETag": '"unchanged"'}, 200)
        if options.get("image"):
            return original, {"Content-Type": "image/jpeg"}, 200
        return news_article("9023161", (url,) if illustrated else ()), {}, 200
    def notify(*args):
        notifications.append(args[2])
        app_module.notify_chat_members(*args)
    def updated(connection, chat_id, message_id):
        updates.append((chat_id, message_id))
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, notify, fetcher=fetch, notify_update=updated) == 1
    before = client.get(f"/api/chats/{feed_id}/messages?read=1", headers=headers).get_json()["messages"][0]
    assert before["attachments"] == []
    illustrated = True
    reset_poll(application, "news")
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, notify, fetcher=fetch, notify_update=updated) == 0
    after = client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"][0]
    assert all(before[field] == after[field] for field in ("id", "body", "created_at", "client_id"))
    assert len(after["attachments"]) == 1 and client.get(after["attachment"]["url"]).data == original
    assert notifications == [before["id"]] and updates == [(feed_id, before["id"])]
    assert next(chat for chat in client.get("/api/state").get_json()["chats"] if chat["id"] == feed_id)["unread_count"] == 0
    reset_poll(application, "news")
    previous_requests = len(requests)
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, notify, fetcher=fetch, notify_update=updated) == 0
    assert len(requests) == previous_requests + 1
    assert notifications == [before["id"]] and len(updates) == 1


def test_failed_news_illustration_keeps_text_and_source_import_successful(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    payload = rss([{"title": "Новость без фото", "url": "https://www.kommersant.ru/doc/9023161", "description": "Сохраняем описание"}])
    def fetch(url, key, limit, **options):
        if "/rss/" in url:
            return payload, {}, 200
        if options.get("image"):
            raise TimeoutError("illustration unavailable")
        return news_article("9023161", ("https://iv.kommersant.ru/Issues.photo2/NEWS/lead.jpg",)), {}, 200
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 1
    message = client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"][0]
    assert message["attachments"] == [] and "Сохраняем описание" in message["body"]
    with application.app_context():
        assert app_module.get_db().execute("SELECT last_error FROM feed_poll_state WHERE feed_key='news'").fetchone()[0] is None


def test_news_backfill_rotates_past_eight_briefs_without_changing_history_or_alerts(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    stream = BytesIO()
    Image.new("RGB", (29, 19), "green").save(stream, "JPEG")
    original = stream.getvalue()
    image_url = "https://iv.kommersant.ru/Issues.photo2/NEWS/older.jpg"
    phase, articles, notifications, updates = 0, [], [], []

    def fetch(url, key, limit, **options):
        if "/rss/" in url:
            if phase < 2:
                return rss([{"title": "Новость " + str(number), "url": "https://www.kommersant.ru/doc/" + str(number),
                             "age": 32 - number} for number in range(phase * 8, (phase + 1) * 8)]), {}, 200
            if phase == 3:
                return rss([{"title": "Новая краткая новость", "url": "https://www.kommersant.ru/doc/16"}]), {}, 200
            return b"", {}, 304
        if options.get("image"):
            return original, {}, 200
        identity = url.rsplit("/", 1)[-1]
        articles.append(identity)
        return news_article(identity, (image_url,) if phase >= 2 and identity == "0" else ()), {}, 200

    def notify(*args):
        notifications.append(args[2])
        app_module.notify_chat_members(*args)

    def updated(connection, chat_id, message_id):
        updates.append((chat_id, message_id))

    for phase in range(2):
        reset_poll(application, "news")
        assert takt_feeds.poll_feed(application, "news", app_module.get_db, notify, fetcher=fetch) == 8
    before = client.get(f"/api/chats/{feed_id}/messages?read=1", headers=headers).get_json()["messages"]
    assert len(before) == 16 and all(not message["attachments"] for message in before)
    # A restarted app begins the sweep with the oldest eligible message.
    application.extensions.pop("news_backfill_cursor", None)
    visited = set()
    for phase in range(2, 5):
        articles.clear()
        reset_poll(application, "news")
        assert takt_feeds.poll_feed(application, "news", app_module.get_db, notify, fetcher=fetch,
                                   notify_update=updated) == (1 if phase == 3 else 0)
        assert len(articles) <= 8 and len(articles) == len(set(articles))
        visited.update(articles)
    assert {str(number) for number in range(16)} <= visited
    after = client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"]
    by_id = {message["id"]: message for message in after}
    for message in before:
        assert all(by_id[message["id"]][field] == message[field] for field in ("id", "body", "created_at", "client_id"))
    illustrated = [message for message in after if message["attachments"]]
    assert len(illustrated) == 1 and illustrated[0]["body"].endswith("/doc/0")
    assert client.get(illustrated[0]["attachment"]["url"]).data == original
    assert len(notifications) == 17 and updates == [(feed_id, illustrated[0]["id"])]
    assert next(chat for chat in client.get("/api/state").get_json()["chats"] if chat["id"] == feed_id)["unread_count"] == 1


def test_news_article_fetch_bound_is_shared_with_backfill_and_new_posts_keep_their_images(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    phase, articles = 0, []
    stream = BytesIO()
    Image.new("RGB", (23, 17), "blue").save(stream, "JPEG")
    original = stream.getvalue()
    def fetch(url, key, limit, **options):
        if "/rss/" in url:
            return rss([{"title": "Новость " + str(number), "url": "https://www.kommersant.ru/doc/" + str(number), "age": number % 8}
                        for number in range(phase * 8, (phase + 1) * 8)]), {}, 200
        if options.get("image"):
            return original, {}, 200
        articles.append(url)
        identity = url.rsplit("/", 1)[-1]
        return news_article(identity, ("https://iv.kommersant.ru/Issues.photo2/NEWS/" + identity + ".jpg",) if phase else ()), {}, 200
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 8
    assert len(articles) == 8
    phase = 1
    articles.clear()
    reset_poll(application, "news")
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 8
    assert len(articles) == 8 and len(set(articles)) == 8
    messages = client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"]
    assert len(messages) == 16
    assert sum(bool(message["attachments"]) for message in messages) == 8
    assert any(message["attachments"] and "/doc/8" in message["body"] for message in messages)
    assert any(message["attachments"] and int(message["body"].rsplit("/", 1)[-1]) < 8 for message in messages)
    assert client.get(next(message["attachment"]["url"] for message in messages if message["attachments"])).data == original
    reset_poll(application, "news")
    articles.clear()
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 0
    assert len(articles) == 8
    assert all(message["attachments"] for message in client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"])


def test_read_only_feed_keeps_reactions_reading_forwarding_and_normal_chat_sends(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/news/subscribe", headers=headers).get_json()["chat"]["id"]
    feed_payload = rss([{"title": "Один заголовок", "url": "https://www.kommersant.ru/doc/111"}])
    takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members,
                         fetcher=lambda *args, **kwargs: (feed_payload, {}, 200))
    message = client.get(f"/api/chats/{feed_id}/messages?read=1", headers=headers).get_json()["messages"][0]
    for suffix in ("messages", "media", "attachments", "typing", "calls"):
        result = client.post(f"/api/chats/{feed_id}/{suffix}", headers=headers, json={"body": "Попытка публикации"})
        assert result.status_code == 403 and result.get_json()["code"] == "FEED_READ_ONLY"
    assert client.put(f"/api/chats/{feed_id}/draft", headers=headers, json={"body": "Черновик"}).status_code == 403
    for method in (client.put, client.delete):
        assert method(f"/api/messages/{message['id']}/pin", headers=headers).get_json()["code"] == "FEED_READ_ONLY"
    assert client.put(f"/api/messages/{message['id']}/reactions", headers=headers, json={"emoji": "❤️"}).status_code == 200
    saved = next(chat for chat in client.get("/api/state").get_json()["chats"] if chat["saved"])
    forwarded = client.post(f"/api/messages/{message['id']}/forward", headers=headers, json={"chat_id": saved["id"]})
    assert forwarded.status_code == 201
    assert client.post(f"/api/messages/{forwarded.get_json()['message']['id']}/forward", headers=headers, json={"chat_id": feed_id}).get_json()["code"] == "FEED_READ_ONLY"
    normal = client.post("/api/chats", headers=headers, json={"kind": "group", "title": "Обычная группа", "usernames": ["anton"]}).get_json()["chat"]
    assert client.post(f"/api/chats/{normal['id']}/messages", headers=headers, json={"body": "Прежняя отправка работает"}).status_code == 201
    assert client.post(f"/api/chats/{feed_id}/members", headers=headers, json={"username": "anton"}).status_code == 403


def test_saved_forward_links_only_to_an_accessible_origin_and_keeps_its_copy(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    saved = next(chat["id"] for chat in client.get("/api/state").json["chats"] if chat["saved"])
    group = client.post("/api/chats", headers=headers, json={
        "kind": "group", "title": "Обсуждение", "usernames": ["anton"],
    }).json["chat"]["id"]
    feed = client.post("/api/feeds/news/subscribe", headers=headers).json["chat"]["id"]
    payload = rss([{"title": "Материал", "url": "https://www.kommersant.ru/doc/121"}])
    takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members,
                         fetcher=lambda *args, **kwargs: (payload, {}, 200))
    post = client.get(f"/api/chats/{feed}/messages?peek=1").json["messages"][0]
    attribution = {"id": post["id"], "sender": post["sender"]}

    def forward(message, destination):
        response = client.post(f"/api/messages/{message['id']}/forward", headers=headers, json={"chat_id": destination})
        assert response.status_code == 201
        return response.json["message"]

    def saved_copy():
        return client.get(f"/api/chats/{saved}/messages?peek=1").json["messages"][0]

    assert post["forward"] is None
    assert forward(post, group)["forward"] == attribution
    copy = forward(post, saved)
    assert forward(copy, group)["forward"] == {"id": copy["id"], "sender": copy["sender"]}
    assert copy["forward"] == saved_copy()["forward"] == {**attribution, "chat_id": feed}
    assert client.post(f"/api/chats/{feed}/trash", headers=headers).status_code == 200
    assert saved_copy()["forward"] == attribution
    assert client.delete(f"/api/chats/{feed}", headers=headers).status_code == 200
    assert saved_copy()["forward"] == attribution
    assert client.post("/api/feeds/news/subscribe", headers=headers).status_code == 200
    assert saved_copy()["forward"] == copy["forward"]
    with application.app_context():
        db = app_module.get_db()
        db.execute("UPDATE messages SET deleted_at='now', body='changed' WHERE id=?", (post["id"],))
        db.commit()
    retained = saved_copy()
    assert retained["forward"] == attribution
    assert retained["body"] == post["body"]


def test_trashing_and_removing_feed_does_not_silently_resubscribe(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/memes/subscribe", headers=headers).get_json()["chat"]["id"]
    assert client.post(f"/api/chats/{feed_id}/trash", headers=headers).status_code == 200
    state = client.get("/api/state").get_json()
    assert not state["feeds"][1]["subscribed"]
    assert all(chat["id"] != feed_id for chat in state["chats"])
    assert client.delete(f"/api/chats/{feed_id}", headers=headers).status_code == 200
    assert not client.get("/api/state").get_json()["feeds"][1]["subscribed"]
    assert client.get(f"/api/chats/{feed_id}/messages").status_code == 404
    assert client.post("/api/feeds/memes/subscribe", headers=headers).get_json()["chat"]["id"] == feed_id


def test_rss_decodes_real_source_encodings_and_rejects_unsafe_xml_and_urls():
    item = meme_item()
    data = rss([{"title": "Жиза", "url": item.url, "description": '<p><img src="' + item.images[0] + '"></p>'}], "windows-1251")
    parsed = takt_feeds.parse_rss(data, {"Content-Type": "text/html; charset=windows-1251"}, "memes")
    assert parsed[0].title == "Жиза" and parsed[0].images == item.images
    assert takt_feeds.parse_rss(b"\xef\xbb\xbf" + rss([{"title": "Новости", "url": "https://www.kommersant.ru/doc/1"}]), {}, "news")[0].title == "Новости"
    with pytest.raises(ValueError):
        takt_feeds.parse_rss(b'<!DOCTYPE rss [<!ENTITY leak SYSTEM "file:///private">]><rss><channel/></rss>', {}, "news")
    assert takt_feeds.canonical_url("https://pikabu.ru.evil.test/story/1", "memes") is None
    assert takt_feeds.canonical_url("https://127.0.0.1/", "news") is None
    assert takt_feeds.canonical_url("https://cs5.pikabu.ru/account", "memes", image=True) is None
    assert takt_feeds.canonical_url("https://user:pass@cs5.pikabu.ru/s/file.jpg", "memes", image=True) is None
    assert takt_feeds.canonical_url("https://pikabu.ru/xmlfeeds.php?cmd=popular", "memes").endswith("?cmd=popular")
    assert takt_feeds.canonical_url("https://cs5.pikabu.ru/s/file.jpg?token=x", "memes", image=True).endswith("?token=x")
    duplicates = rss([{"title": "Один материал", "url": "https://www.kommersant.ru/doc/123?utm_source=one"},
                      {"title": "Один материал", "url": "https://www.kommersant.ru/doc/123?utm_source=two"}])
    canonical = takt_feeds.parse_rss(duplicates, {}, "news")
    assert len(canonical) == 1 and canonical[0].url == "https://www.kommersant.ru/doc/123"
    with pytest.raises(ValueError):
        takt_feeds.SafeRedirects("news", False).redirect_request(Request("https://www.kommersant.ru/rss/news.xml"), None, 302, "Found", {}, "http://127.0.0.1/")


@pytest.mark.parametrize("tags,nsfw,overrides,expected", [
    (("Мемы", "Кот"), False, {}, True), (("Мем",), False, {}, True),
    (("Фотография", "Реклама"), False, {}, False), (("Мемы",), True, {}, False),
    (("Мемы", "18+"), False, {}, False), (("Мемы",), False, {"pageRecordID": "wrong"}, False),
    (("Мемы",), False, {"isDeleted": True}, False), (("Мемы",), False, {"isNsfwRestrictedCountry": True}, False),
])
def test_meme_requires_exact_story_tags_and_explicit_safe_metadata(tags, nsfw, overrides, expected):
    assert takt_feeds.is_safe_meme(meme_item(), story(tags=tags, nsfw=nsfw, **overrides), {"Content-Type": "text/html; charset=windows-1251"}) is expected


def test_other_story_meme_tags_and_missing_metadata_cannot_pass_the_filter():
    headers = {"Content-Type": "text/html; charset=windows-1251"}
    assert not takt_feeds.is_safe_meme(meme_item(), story(story_id="other"), headers)
    assert not takt_feeds.is_safe_meme(meme_item(), b'<article class="story" data-story-id="14403450"><a class="tags__tag" data-tag="Mem"></a></article>', {})
    # The site's global navigation contains adult topics even for safe stories.
    assert takt_feeds.is_safe_meme(meme_item(), story() + "<nav>18+ Эротика</nav>".encode("cp1251"), headers)


def test_meme_import_preserves_original_image_and_caches_rejections(tmp_path):
    application = make_app(tmp_path)
    client = application.test_client()
    headers = login(client)
    feed_id = client.post("/api/feeds/memes/subscribe", headers=headers).get_json()["chat"]["id"]
    image_stream = BytesIO()
    Image.new("RGB", (7, 5), (120, 45, 200)).save(image_stream, format="PNG")
    original = image_stream.getvalue()
    entries = []
    for number in range(3):
        entries.append({"title": "Мем" if number == 0 else "Фото", "url": f"https://pikabu.ru/story/test_{14403450+number}",
                        "age": number, "description": '<img src="https://cs5.pikabu.ru/s/2026/10/08/img.jpg">'})
    payload = tag_page(entries)
    requests = []

    def fetch(url, key, limit, **options):
        requests.append(url)
        if "/tag/" in url:
            return payload, {"Content-Type": "text/html; charset=windows-1251"}, 200
        if options.get("image"):
            return original, {"Content-Type": "image/png"}, 200
        identity = url.rsplit("_", 1)[-1]
        return story(story_id=identity, tags=("Мемы",) if identity == "14403450" else ("Фото",)), {"Content-Type": "text/html; charset=windows-1251"}, 200

    assert takt_feeds.poll_feed(application, "memes", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 1
    message = client.get(f"/api/chats/{feed_id}/messages").get_json()["messages"][0]
    assert message["attachment"]["content_type"] == "image/png"
    assert (message["attachment"]["width"], message["attachment"]["height"]) == (7, 5)
    assert client.get(message["attachment"]["url"]).data == original
    assert message["attachment"]["url"].startswith("/api/attachments/")
    reset_poll(application, "memes")
    previous_requests = len(requests)
    assert takt_feeds.poll_feed(application, "memes", app_module.get_db, app_module.notify_chat_members, fetcher=fetch) == 0
    assert len(requests) == previous_requests + 1
    with application.app_context():
        db = app_module.get_db()
        assert db.execute("SELECT COUNT(*) FROM feed_items WHERE feed_key='memes' AND message_id IS NULL").fetchone()[0] == 2


def test_tag_page_uses_story_originals_and_rejects_stale_mismatched_and_external_cards():
    now = datetime.now(UTC)
    entries = [
        {"title": "Настоящий мем", "url": "https://pikabu.ru/story/meme_14403450", "date": now},
        {"title": "Старый мем", "url": "https://pikabu.ru/story/old_14403451", "date": now - timedelta(days=8)},
        {"title": "Чужой ID", "url": "https://pikabu.ru/story/wrong_14403452", "story_id": "1", "date": now},
        {"title": "Чужой сайт", "url": "https://evil.test/story/meme_14403453", "date": now},
    ]
    parsed = takt_feeds.parse_meme_candidates(tag_page(entries), {"Content-Type": "text/html; charset=windows-1251"}, instant=now)
    assert len(parsed) == 1 and parsed[0].title == "Настоящий мем"
    assert parsed[0].images == ("https://cs5.pikabu.ru/s/2026/10/08/image.jpg",)
    assert parsed[0].url.endswith("_14403450")
    fallback = '<article class="story" data-story-id="14403450"><a class="story__title-link" href="/story/meme_14403450">Мем</a><time datetime="' + now.isoformat() + '"></time><img class="story-image__image" data-src="https://cs5.pikabu.ru/s/lazy.jpg"></article>'
    assert takt_feeds.parse_meme_candidates(fallback.encode(), {}, instant=now)[0].images == ("https://cs5.pikabu.ru/s/lazy.jpg",)
    with pytest.raises(ValueError, match="story cards"):
        takt_feeds.parse_meme_candidates(b"<html>captcha</html>", {})


def test_expired_error_does_not_erase_content_and_active_lease_prevents_fetch(tmp_path):
    application = make_app(tmp_path)
    application.extensions["news_backfill_cursor"] = 123
    with application.app_context():
        db = app_module.get_db()
        takt_feeds.ensure_feeds(db)
        db.execute("UPDATE feed_poll_state SET lease_until=? WHERE feed_key='news'", (int(datetime.now(UTC).timestamp()) + 300,))
        db.commit()
    def must_not_fetch(*args, **kwargs):
        raise AssertionError("another worker holds the lease")
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=must_not_fetch) == 0
    assert application.extensions["news_backfill_cursor"] == 123
    reset_poll(application, "news")
    payload = rss([{"title": "Сохранённый пост", "url": "https://www.kommersant.ru/doc/1"}])
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=lambda *args, **kwargs: (payload, {}, 200)) == 1
    reset_poll(application, "news")
    def unavailable(*args, **kwargs):
        raise TimeoutError("upstream failed")
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members, fetcher=unavailable) == 0
    with application.app_context():
        db = app_module.get_db()
        assert db.execute("SELECT COUNT(*) FROM feed_items WHERE message_id IS NOT NULL").fetchone()[0] == 1
        poll = db.execute("SELECT * FROM feed_poll_state WHERE feed_key='news'").fetchone()
        assert poll["last_error"] == "TimeoutError" and poll["lease_until"] == 0
        assert poll["next_poll_at"] > datetime.now(UTC).timestamp()


def test_reserved_bot_username_cannot_replace_or_block_a_human_account(tmp_path):
    application = make_app(tmp_path)
    with application.app_context():
        db = app_module.get_db()
        human = db.execute("INSERT INTO users(username,display_name,avatar,created_at) VALUES('takt_feed_news','Пользователь','П',?)", (takt_feeds.timestamp(),)).lastrowid
        takt_feeds.ensure_feeds(db)
        db.commit()
        bot = db.execute("SELECT * FROM users WHERE platform_user_id='takt:feed:news'").fetchone()
        assert bot["id"] != human and bot["username"].startswith("takt_feed_news_")
        assert db.execute("SELECT platform_user_id FROM users WHERE id=?", (human,)).fetchone()[0] is None


def test_concurrent_first_requests_start_one_poller(tmp_path, monkeypatch):
    application = make_app(tmp_path, FEEDS_POLLING_ENABLED=True)
    actual_thread = threading.Thread
    created, barrier, started = [], threading.Barrier(8), threading.Event()

    def delayed_thread(*args, **kwargs):
        if kwargs.get("name") == "takt-feed-poller":
            created.append(kwargs["name"])
            time.sleep(0.02)  # A constructor may yield before the extension is registered.
        return actual_thread(*args, **kwargs)

    monkeypatch.setattr(takt_feeds.threading, "Thread", delayed_thread)
    monkeypatch.setattr(takt_feeds, "poll_feed", lambda *args, **kwargs: started.set())

    def first_request():
        barrier.wait(timeout=3)
        takt_feeds.start_poller(application, app_module.get_db, app_module.notify_chat_members)

    try:
        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = [pool.submit(first_request) for _ in range(8)]
            for future in futures:
                future.result(timeout=5)
        assert started.wait(timeout=1)
        assert created == ["takt-feed-poller"]
    finally:
        application.extensions["feed_poller_stop"].set()
        application.extensions["feed_poller_thread"].join(timeout=1)


@pytest.mark.parametrize("value,expected", [
    (None, False), ("", False), ("feeds-v10", False), ("not-feeds-v1", False),
    ("feeds-v1; other", False), ("other, FEEDS-V1 , next", True), (" feeds-v1 ", True),
])
def test_feed_capability_is_an_exact_comma_separated_token(tmp_path, value, expected):
    application = make_app(tmp_path)
    headers = {} if value is None else {"X-Takt-Features": value}
    with application.test_request_context(headers=headers):
        assert app_module.request_supports_feeds() is expected


def test_same_account_old_client_hides_pc_feeds_without_losing_normal_messages(tmp_path):
    application = make_app(tmp_path)
    pc, old = application.test_client(), application.test_client()
    pc_headers, old_headers = login(pc), login(old, feeds=False)
    before = old.get("/api/state").get_json()
    assert before["feeds"] == []
    user_id = before["current_user"]["id"]
    saved = next(chat for chat in before["chats"] if chat["saved"])
    feed_id = pc.post("/api/feeds/news/subscribe", headers=pc_headers).get_json()["chat"]["id"]
    payload = rss([{"title": "Скрытая лента capabilityprobe", "url": "https://www.kommersant.ru/doc/222"}])
    assert takt_feeds.poll_feed(application, "news", app_module.get_db, app_module.notify_chat_members,
                                fetcher=lambda *args, **kwargs: (payload, {}, 200)) == 1
    post = pc.get(f"/api/chats/{feed_id}/messages").get_json()["messages"][0]
    normal = old.post(f"/api/chats/{saved['id']}/messages", headers=old_headers,
                      json={"body": "Обычный чат capabilityprobe"}).get_json()["message"]
    with application.app_context():
        db = app_module.get_db()
        bot = db.execute("SELECT id FROM users WHERE platform_user_id='takt:feed:news'").fetchone()["id"]
        # Simulate retained personal/legacy rows. Visibility must not rely on these
        # rows being absent merely because current feed publication is read-only.
        now = takt_feeds.timestamp()
        db.execute("INSERT INTO inbox_items(user_id,chat_id,message_id,kind,status,remind_at,note,created_at) VALUES(?,?,?,'reply','later',?,'feed reminder',?)",
                   (user_id, feed_id, post["id"], (datetime.now(UTC) + timedelta(hours=2)).isoformat(), now))
        db.execute("INSERT INTO drafts(user_id,chat_id,body,updated_at) VALUES(?,?,'legacy feed draft',?)", (user_id, feed_id, now))
        db.execute("INSERT INTO calls(id,chat_id,initiator_id,mode,status,created_at) VALUES('legacy-feed-call',?,?,'audio','ringing',?)", (feed_id, bot, now))
        db.commit()
    old_state, pc_state = old.get("/api/state").get_json(), pc.get("/api/state").get_json()
    assert old_state["current_user"]["id"] == pc_state["current_user"]["id"] == user_id
    assert old_state["feeds"] == []
    assert all(chat["id"] != feed_id for chat in old_state["chats"])
    assert {chat["id"] for chat in old_state["chats"]} == {chat["id"] for chat in before["chats"]}
    assert next(chat for chat in old_state["chats"] if chat["saved"])["last_message_id"] == normal["id"]
    for field in ("inbox", "drafts", "calls"):
        assert all(row["chat_id"] != feed_id for row in old_state[field])
        assert any(row["chat_id"] == feed_id for row in pc_state[field])
    assert old_state["incoming_call"] is None
    assert pc_state["incoming_call"]["id"] == "legacy-feed-call"
    assert pc_state["feeds"][0]["subscribed"] is True
    assert any(chat["id"] == feed_id for chat in pc_state["chats"])
    assert pc.get("/api/state", headers={"X-Takt-Features": ""}).get_json()["feeds"] == []
    old_events = old.get(f"/api/events?after={before['event_cursor']}&wait=0").get_json()
    assert old_events["cursor"] > before["event_cursor"]
    assert all(event["chat_id"] != feed_id for event in old_events["events"])
    assert any(event["payload"].get("message_id") == normal["id"] for event in old_events["events"])
    with application.app_context():
        assert app_module.get_db().execute("SELECT delivered_at FROM messages WHERE id=?", (post["id"],)).fetchone()[0] is None
    pc_events = pc.get(f"/api/events?after={before['event_cursor']}&wait=0").get_json()
    assert pc_events["cursor"] == old_events["cursor"]
    assert any(event["payload"].get("message_id") == post["id"] for event in pc_events["events"])
    assert {result["chat_id"] for result in old.get("/api/search?q=capabilityprobe").get_json()["results"]} == {saved["id"]}
    assert {result["chat_id"] for result in pc.get("/api/search?q=capabilityprobe").get_json()["results"]} == {saved["id"], feed_id}
    # Capability is a compatibility signal, not a replacement for authorization.
    # Explicit feed/history endpoints retain the existing membership checks.
    assert old.get("/api/feeds").get_json()["feeds"]
    assert old.get(f"/api/chats/{feed_id}/messages").status_code == 200
    assert pc.post(f"/api/chats/{feed_id}/trash", headers=pc_headers).status_code == 200
    assert all(chat["id"] != feed_id for chat in old.get("/api/chats/trash").get_json()["chats"])
    assert any(chat["id"] == feed_id for chat in pc.get("/api/chats/trash").get_json()["chats"])


def test_hidden_feed_event_pages_advance_cursors_and_capability_cannot_restore_revoked_access(tmp_path):
    application = make_app(tmp_path)
    pc, old = application.test_client(), application.test_client()
    pc_headers = login(pc)
    login(old, feeds=False)
    feed_id = pc.post("/api/feeds/news/subscribe", headers=pc_headers).get_json()["chat"]["id"]
    state = pc.get("/api/state").get_json()
    user_id = state["current_user"]["id"]
    saved = next(chat for chat in state["chats"] if chat["saved"])
    with application.app_context():
        db = app_module.get_db()
        after = db.execute("SELECT COALESCE(MAX(id),0) FROM realtime_events WHERE user_id=?", (user_id,)).fetchone()[0]
        now = takt_feeds.timestamp()
        db.executemany("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'chat',?,?)",
                       [(user_id, feed_id, json.dumps({"action": "feed-private-marker", "index": index}), now) for index in range(101)])
        normal_id = db.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'chat',?,?)",
                               (user_id, saved["id"], json.dumps({"action": "normal-chat-marker"}), now)).lastrowid
        db.commit()
    first = old.get(f"/api/events?after={after}&wait=0").get_json()
    assert first["events"] == [] and first["cursor"] > after
    assert first["latest_cursor"] == normal_id
    second = old.get(f"/api/events?after={first['cursor']}&wait=0").get_json()
    assert second["cursor"] == normal_id
    assert len(second["events"]) == 1 and second["events"][0]["payload"]["action"] == "normal-chat-marker"
    assert old.get(f"/api/events?after={normal_id}&wait=0").get_json()["events"] == []
    assert len(pc.get(f"/api/events?after={after}&wait=0").get_json()["events"]) == 100
    with application.app_context():
        db = app_module.get_db()
        db.execute("UPDATE chat_members SET removed_at=? WHERE chat_id=? AND user_id=?", (takt_feeds.timestamp(), feed_id, user_id))
        db.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'message',?,?)",
                   (user_id, feed_id, json.dumps({"body": "queued revoked plaintext"}), takt_feeds.timestamp()))
        db.commit()
    revoked = pc.get(f"/api/events?after={normal_id}&wait=0").get_json()
    assert len(revoked["events"]) == 1
    assert revoked["events"][0]["payload"] == {"action": "access-revoked"}
    assert "queued revoked plaintext" not in json.dumps(revoked)
    hidden = old.get(f"/api/events?after={normal_id}&wait=0").get_json()
    assert hidden["events"] == [] and hidden["cursor"] == revoked["cursor"]
    assert pc.get(f"/api/chats/{feed_id}/messages").status_code == 404
