"""Stateless text-only gateway. This module has no database or chat access."""
from __future__ import annotations

import json
import re
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener
from urllib.error import HTTPError, URLError

MAX_PACKET_BYTES = 65536
PRIVACY_NOTICE = "В OpenAI уйдёт только проверенный вами текст. Имена заменяются на устройстве; фото и история не передаются. Обезличивание не гарантирует анонимность. store:false отключает сохранение ответа, но не журналы безопасности провайдера: обычно до 30 дней, с исключениями. ИИ может ошибаться."
ERROR_MESSAGES = {
    "AI_UNAVAILABLE": "Облачный разбор ещё не подключён.",
    "AI_BAD_PACKET": "Проверьте выбранные реплики и подтверждение отправки.",
    "AI_PAYLOAD_TOO_LARGE": "Выбранный фрагмент слишком большой.",
    "AI_RATE_LIMITED": "Слишком много разборов. Попробуйте позже.",
    "AI_BUSY": "Разбор занят. Попробуйте чуть позже.",
    "AI_TIMEOUT": "Разбор не успел завершиться. Повторите вручную.",
    "AI_REFUSED": "Модель не смогла разобрать эту ситуацию.",
    "AI_INVALID_RESPONSE": "Модель вернула неполный разбор. Повторите вручную.",
    "AI_UPSTREAM_ERROR": "Сервис разбора временно недоступен.",
}

class AnalysisError(Exception):
    def __init__(self, code: str, status: int = 400):
        super().__init__(code)
        self.code, self.status = code, status

def _exact(value, keys):
    return isinstance(value, dict) and set(value) == set(keys)

def _text(value, maximum):
    return _scalar_text(value) and bool(value.strip()) and len(value) <= maximum

def _scalar_text(value):
    return isinstance(value, str) and not any(0xD800 <= ord(character) <= 0xDFFF for character in value)

def validate_packet(packet):
    if (not _exact(packet, ("version", "confirmed", "question", "quotes"))
            or type(packet["version"]) is not int or packet["version"] != 1 or packet["confirmed"] is not True
            or not _scalar_text(packet["question"]) or len(packet["question"]) > 1500 or not isinstance(packet["quotes"], list)
            or not 1 <= len(packet["quotes"]) <= 40):
        raise AnalysisError("AI_BAD_PACKET")
    total = 0
    for index, quote in enumerate(packet["quotes"], 1):
        if (not _exact(quote, ("number", "participant", "text")) or type(quote["number"]) is not int
                or quote["number"] != index or not isinstance(quote["participant"], str)
                or not re.fullmatch(r"[A-H]", quote["participant"]) or not _text(quote["text"], 3000)):
            raise AnalysisError("AI_BAD_PACKET")
        total += len(quote["text"])
    if total > 24000:
        raise AnalysisError("AI_BAD_PACKET")
    return True

def validate_analysis(analysis, packet):
    def fail():
        raise AnalysisError("AI_INVALID_RESPONSE", 502)
    participants = {quote["participant"] for quote in packet["quotes"]}
    def evidence(value):
        return (isinstance(value, list) and len(value) <= 40
                and all(type(number) is int and 1 <= number <= len(packet["quotes"]) for number in value)
                and len(set(value)) == len(value))
    if (not _exact(analysis, ("summary", "positions", "assessment", "uncertainties", "next_step"))
            or not _text(analysis["summary"], 2000) or not _text(analysis["next_step"], 2000)
            or not isinstance(analysis["positions"], list) or not 1 <= len(analysis["positions"]) <= len(participants)
            or not isinstance(analysis["uncertainties"], list) or len(analysis["uncertainties"]) > 10
            or not all(_text(value, 1000) for value in analysis["uncertainties"])):
        fail()
    seen = set()
    for position in analysis["positions"]:
        if (not _exact(position, ("participant", "position", "evidence"))
                or not isinstance(position["participant"], str) or position["participant"] not in participants
                or position["participant"] in seen or not _text(position["position"], 2000) or not evidence(position["evidence"])):
            fail()
        seen.add(position["participant"])
    assessment = analysis["assessment"]
    if (not _exact(assessment, ("conclusion", "better_supported", "evidence")) or not _text(assessment["conclusion"], 3000)
            or not isinstance(assessment["better_supported"], str)
            or assessment["better_supported"] not in participants | {"neither", "unclear"} or not evidence(assessment["evidence"])):
        fail()
    # Match compact JSON.stringify from JS, including Unicode codepoints.
    if len(json.dumps(analysis, ensure_ascii=False, separators=(",", ":"))) > 16000:
        fail()
    return True

def service_url(config):
    raw = str(config.get("TAKT_AI_SERVICE_URL", "")).strip()
    token = str(config.get("TAKT_AI_SERVICE_TOKEN", "")).strip()
    try:
        url = urlsplit(raw)
        if (len(token) < 32 or url.username or url.password or url.query or url.fragment or url.path not in ("", "/")
                or not url.hostname):
            return None
        if url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost", "::1"}:
            pass
        elif url.scheme == "https" and url.port in (None, 443) and url.hostname in {
                host.strip().lower() for host in str(config.get("TAKT_AI_SERVICE_ALLOWED_HOSTS", "")).split(",") if host.strip()}:
            pass
        else:
            return None
        return raw.rstrip("/")
    except ValueError:
        return None

class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

_opener = build_opener(_NoRedirect())

def relay_request(config, path, packet=None):
    base = service_url(config)
    if not base or path not in {"/status", "/analyze"}:
        raise AnalysisError("AI_UNAVAILABLE", 503)
    data = None if packet is None else json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if data is not None and len(data) > MAX_PACKET_BYTES:
        raise AnalysisError("AI_PAYLOAD_TOO_LARGE", 413)
    req = Request(base + path, data=data, method="GET" if data is None else "POST", headers={
        "Authorization": "Bearer " + str(config["TAKT_AI_SERVICE_TOKEN"]).strip(), "Content-Type": "application/json",
    })
    try:
        with _opener.open(req, timeout=3 if data is None else 50) as response:
            raw = response.read(MAX_PACKET_BYTES + 1)
            if len(raw) > MAX_PACKET_BYTES:
                raise AnalysisError("AI_INVALID_RESPONSE", 502)
            result = json.loads(raw)
    except HTTPError as error:
        # Upstream bodies can include secrets/text: never relay or log them.
        safe_status = {422: ("AI_REFUSED", 422), 429: ("AI_BUSY", 429), 503: ("AI_UNAVAILABLE", 503), 504: ("AI_TIMEOUT", 504)}
        code, status = safe_status.get(error.code, ("AI_UPSTREAM_ERROR", 502))
        error.close()
        raise AnalysisError(code, status) from None
    except TimeoutError:
        raise AnalysisError("AI_TIMEOUT", 504) from None
    except (URLError, ValueError, UnicodeError, RecursionError):
        raise AnalysisError("AI_UPSTREAM_ERROR", 502) from None
    if path == "/status":
        return bool(isinstance(result, dict) and result.get("available") is True and result.get("provider") == "OpenAI")
    if not _exact(result, ("provider", "analysis")) or result["provider"] != "OpenAI":
        raise AnalysisError("AI_INVALID_RESPONSE", 502)
    validate_analysis(result["analysis"], packet)
    return result
