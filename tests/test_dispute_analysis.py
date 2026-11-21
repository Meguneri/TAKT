import copy
import io
import json
from types import SimpleNamespace
from urllib.error import HTTPError, URLError

import pytest
import app as app_module
import takt_dispute as gateway


TOKEN = "fake-relay-token-for-tests-" * 2
CONFIG = {"TAKT_AI_SERVICE_URL": "http://127.0.0.1:8790", "TAKT_AI_SERVICE_TOKEN": TOKEN}

def packet():
    return {"version": 1, "confirmed": True, "question": "Какие аргументы подкреплены?", "quotes": [
        {"number": 1, "participant": "A", "text": "Договорились к восьми."},
        {"number": 2, "participant": "B", "text": "Я не подтверждал время."},
    ]}

def analysis():
    return {"summary": "Разногласие о договорённости.", "positions": [
        {"participant": "A", "position": "Считает время согласованным.", "evidence": [1]},
        {"participant": "B", "position": "Отрицает подтверждение.", "evidence": [2]},
    ], "assessment": {"conclusion": "Нет исходного согласования.", "better_supported": "unclear", "evidence": [1, 2]},
        "uncertainties": ["Не хватает исходной договорённости."], "next_step": "Уточнить подтверждения."}

def application(tmp_path, **overrides):
    return app_module.create_app({"TESTING": True, "SECRET_KEY": "fake-test-secret", "DEMO_MODE": True,
        "DATABASE": str(tmp_path / "dispute-test.sqlite3"), "UPLOAD_FOLDER": str(tmp_path / "uploads"),
        "TAKT_AI_SERVICE_URL": "", "TAKT_AI_SERVICE_TOKEN": "", "TAKT_AI_SERVICE_ALLOWED_HOSTS": "", **overrides})

def login(client):
    result = client.post("/api/auth/demo")
    assert result.status_code == 200
    return {"X-CSRF-Token": result.get_json()["csrf_token"]}

def test_authenticated_csrf_gates_run_before_any_relay(tmp_path, monkeypatch):
    client = application(tmp_path, **CONFIG).test_client()
    monkeypatch.setattr(gateway, "relay_request", lambda *_: pytest.fail("relay must not run"))
    assert client.get("/api/dispute-analysis/config").status_code == 401
    assert client.post("/api/dispute-analysis", json=packet()).status_code == 401
    login(client)
    result = client.post("/api/dispute-analysis", json=packet())
    assert result.status_code == 403 and result.get_json()["code"] == "CSRF"

def test_unconfigured_or_unreachable_service_is_unavailable_not_cloud_fallback(tmp_path, monkeypatch):
    app = application(tmp_path)
    client = app.test_client()
    headers = login(client)
    result = client.get("/api/dispute-analysis/config")
    assert result.get_json()["available"] is False
    assert result.headers["Cache-Control"] == "no-store"
    assert client.post("/api/dispute-analysis", headers=headers, json=packet()).get_json()["code"] == "AI_UNAVAILABLE"
    app.config.update(CONFIG)
    def unavailable(*_):
        raise gateway.AnalysisError("AI_UPSTREAM_ERROR", 502)
    monkeypatch.setattr(gateway, "relay_request", unavailable)
    assert client.get("/api/dispute-analysis/config").get_json()["available"] is False

def test_only_minimal_packet_forwarded_no_history_identity_cookies_or_attachments(tmp_path, monkeypatch):
    app = application(tmp_path, **CONFIG)
    client = app.test_client()
    headers = login(client)
    seen = []
    def relay(_config, path, value=None):
        seen.append((path, value))
        return True if path == "/status" else {"provider": "OpenAI", "analysis": analysis()}
    monkeypatch.setattr(gateway, "relay_request", relay)
    config = client.get("/api/dispute-analysis/config").get_json()
    assert config["available"] and config["max_quotes"] == 40
    result = client.post("/api/dispute-analysis", headers=headers, json=packet())
    assert result.status_code == 200
    assert result.get_json() == {"provider": "OpenAI", "analysis": analysis()}
    assert seen == [("/status", None), ("/analyze", packet())]
    assert result.headers["Cache-Control"] == "no-store"
    serialized = json.dumps(seen, ensure_ascii=False)
    for forbidden in ["user_id", "chat_id", "session", "csrf", "avatar", "attachments", TOKEN]:
        assert forbidden not in serialized

@pytest.mark.parametrize("change", [
    lambda p: p.update(chat_id=1), lambda p: p.update(confirmed=False), lambda p: p.update(version=True),
    lambda p: p.update(question="x" * 1501), lambda p: p.update(quotes=[]),
    lambda p: p.update(question="\ud800"), lambda p: p["quotes"][0].update(text="\ud800"),
    lambda p: p["quotes"][0].update(number=True), lambda p: p["quotes"][0].update(number=2),
    lambda p: p["quotes"][0].update(avatar="/private"), lambda p: p["quotes"][0].update(participant="I"),
    lambda p: p["quotes"][0].update(text="x" * 3001), lambda p: p["quotes"][0].update(text=" "),
    lambda p: p.update(quotes=[{"number": i+1, "participant": "A", "text": "x" * 3000} for i in range(9)]),
])
def test_packet_validation_rejects_extra_fields_and_limits(change):
    value = packet(); change(value)
    with pytest.raises(gateway.AnalysisError, match="AI_BAD_PACKET"):
        gateway.validate_packet(value)

def test_unicode_limits_match_client_codepoints():
    assert gateway.validate_packet({**packet(), "question": ""})
    value = packet(); value["quotes"][0]["text"] = "🙂" * 3000
    assert gateway.validate_packet(value)

def test_invalid_unicode_request_is_400_not_500(tmp_path, monkeypatch):
    client = application(tmp_path, **CONFIG).test_client()
    headers = login(client)
    monkeypatch.setattr(gateway, "relay_request", lambda *_: pytest.fail("relay must not run"))
    value = packet(); value["question"] = "\ud800"
    assert client.post("/api/dispute-analysis", headers=headers, json=value).status_code == 400

def test_invalid_oversized_and_wrong_media_requests_cannot_reach_relay(tmp_path, monkeypatch):
    client = application(tmp_path, **CONFIG).test_client()
    headers = login(client)
    monkeypatch.setattr(gateway, "relay_request", lambda *_: pytest.fail("relay must not run"))
    for value in [dict(packet(), user_id=1), dict(packet(), tools=["history"])]:
        assert client.post("/api/dispute-analysis", headers=headers, json=value).status_code == 400
    assert client.post("/api/dispute-analysis", headers=headers, data="{}", content_type="text/plain").status_code == 400
    assert client.post("/api/dispute-analysis", headers=headers, data="{", content_type="application/json").status_code == 400
    assert client.post("/api/dispute-analysis", headers=headers, data="[" * 5000 + "0" + "]" * 5000, content_type="application/json").status_code == 400
    assert client.post("/api/dispute-analysis", headers=headers, data="x" * 65537, content_type="application/json").status_code == 413

def test_dedicated_rate_budget_before_provider_and_safe_error(tmp_path, monkeypatch):
    client = application(tmp_path, **CONFIG).test_client()
    headers = login(client)
    calls = []
    monkeypatch.setattr(gateway, "relay_request", lambda *_: calls.append(1) or {"provider": "OpenAI", "analysis": analysis()})
    for _ in range(3):
        assert client.post("/api/dispute-analysis", headers=headers, json=packet()).status_code == 200
    assert client.post("/api/dispute-analysis", headers=headers, json=packet()).status_code == 429
    assert len(calls) == 3

@pytest.mark.parametrize("url", ["http://evil.test", "https://evil.test", "http://127.0.0.1:8790/other", "http://key@127.0.0.1:8790", "http://127.0.0.1:8790?token=x", "file:///etc/passwd", "https://allowed.test:8443"])
def test_relay_destination_is_fixed_admin_configuration_without_redirect_or_client_url(url):
    assert gateway.service_url({**CONFIG, "TAKT_AI_SERVICE_URL": url, "TAKT_AI_SERVICE_ALLOWED_HOSTS": "allowed.test"}) is None
    assert gateway.service_url({**CONFIG, "TAKT_AI_SERVICE_URL": "https://allowed.test", "TAKT_AI_SERVICE_ALLOWED_HOSTS": "allowed.test"}) == "https://allowed.test"

def test_relay_http_is_no_redirect_exact_headers_and_validates_output(monkeypatch):
    seen = []
    def opened(req, timeout):
        seen.append((req, timeout))
        return io.BytesIO(json.dumps({"provider": "OpenAI", "analysis": analysis()}, ensure_ascii=False).encode())
    monkeypatch.setattr(gateway, "_opener", SimpleNamespace(open=opened))
    assert gateway.relay_request(CONFIG, "/analyze", packet())["analysis"] == analysis()
    req, timeout = seen[0]
    assert req.full_url == "http://127.0.0.1:8790/analyze" and timeout == 50
    assert req.header_items() == [("Authorization", "Bearer " + TOKEN), ("Content-type", "application/json")]
    assert json.loads(req.data) == packet()
    assert gateway._NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.test") is None

@pytest.mark.parametrize("change", [
    lambda a: a.update(user_id=1), lambda a: a["positions"][0].update(participant="H"),
    lambda a: a["assessment"].update(better_supported="H"), lambda a: a["assessment"].update(evidence=[999]),
    lambda a: a["assessment"].update(evidence=[True]), lambda a: a["assessment"].update(evidence=[1, 1]),
    lambda a: a.update(summary="x" * 2001), lambda a: a["positions"].append(a["positions"][0]),
])
def test_invalid_model_citations_participants_and_shape_are_not_accepted(change):
    value = analysis(); change(value)
    with pytest.raises(gateway.AnalysisError, match="AI_INVALID_RESPONSE"):
        gateway.validate_analysis(value, packet())

@pytest.mark.parametrize("failure,code", [(HTTPError("http://relay", 500, "PRIVATE SECRET", {}, io.BytesIO(b"PRIVATE PROMPT")), "AI_UPSTREAM_ERROR"),
    (HTTPError("http://relay", 302, "redirect", {}, None), "AI_UPSTREAM_ERROR"), (TimeoutError("PRIVATE"), "AI_TIMEOUT"), (URLError("PRIVATE"), "AI_UPSTREAM_ERROR")])
def test_provider_failures_never_leak_bodies_credentials_or_prompts(monkeypatch, failure, code):
    def opened(*_, **__):
        raise failure
    monkeypatch.setattr(gateway, "_opener", SimpleNamespace(open=opened))
    with pytest.raises(gateway.AnalysisError) as caught:
        gateway.relay_request(CONFIG, "/analyze", packet())
    assert str(caught.value) == code

def test_flask_routes_do_not_fetch_chat_history_or_store_analysis():
    source = app_module.api_dispute_analysis if hasattr(app_module, "api_dispute_analysis") else None
    assert source is None  # Routes are created inside create_app, not globally stateful clients.
    source = __import__("inspect").getsource(app_module.create_app)
    block = source.split('@app.get("/api/dispute-analysis/config")', 1)[1].split('@app.get("/api/media/config")', 1)[0]
    for forbidden in ["SELECT", "FROM messages", "FROM attachments", "INSERT", "OPENAI_API_KEY", "previous_response_id"]:
        assert forbidden not in block
