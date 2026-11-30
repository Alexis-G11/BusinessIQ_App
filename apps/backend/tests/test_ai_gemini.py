"""Gemini assistant path, against a simulated Gemini API (no network, no key)."""
import asyncio
import json

import httpx
import pytest

from app.config import settings
from app.routers.assistant import TOOLS
from app.services import ai_gemini
from app.services.ai_gemini import GeminiBusy, gemini_chat, gemini_tools


def _fake(monkeypatch, handler):
    real = httpx.AsyncClient

    def factory(*a, **kw):
        kw["transport"] = httpx.MockTransport(handler)
        return real(*a, **kw)

    monkeypatch.setattr(ai_gemini.httpx, "AsyncClient", factory)
    monkeypatch.setattr(settings, "gemini_api_key", "test-key")
    monkeypatch.setattr(settings, "gemini_model", "main-model")
    monkeypatch.setattr(settings, "gemini_fallback_model", "lite-model")
    monkeypatch.setattr(ai_gemini, "RETRY_DELAY_SECONDS", 0)
    monkeypatch.setattr(ai_gemini, "_discovered", None)


def test_tool_schemas_are_gemini_safe():
    decl = gemini_tools(TOOLS)[0]["functionDeclarations"]
    assert {d["name"] for d in decl} == {t["name"] for t in TOOLS}
    assert "default" not in json.dumps(decl)
    dash = next(d for d in decl if d["name"] == "get_dashboard")
    assert "Default 30" in dash["parameters"]["properties"]["period_days"]["description"]


def test_tool_call_then_answer(monkeypatch):
    seen = []

    def handler(req: httpx.Request):
        body = json.loads(req.content)
        seen.append((req.url.path, req.headers.get("x-goog-api-key"), body))
        if len(seen) == 1:
            return httpx.Response(200, json={"candidates": [{"content": {"role": "model", "parts": [
                {"functionCall": {"name": "get_dashboard", "args": {"period_days": 7}}, "thoughtSignature": "sig-123"}]}}]})
        return httpx.Response(200, json={"candidates": [{"content": {"role": "model", "parts": [
            {"text": "thinking...", "thought": True}, {"text": "Revenue for the last 7 days was RWF 1,500."}]}}]})

    _fake(monkeypatch, handler)
    calls = []

    async def run_tool(name, args):
        calls.append((name, args))
        return json.dumps({"revenue": 1500})

    reply, used, model = asyncio.run(gemini_chat("system", [{"role": "user", "content": "How were sales?"}], TOOLS, run_tool, 6))
    assert reply == "Revenue for the last 7 days was RWF 1,500."
    assert used == [("get_dashboard", {"period_days": 7})] and calls == used
    assert model == "main-model"
    assert seen[0][0].endswith("/models/main-model:generateContent") and seen[0][1] == "test-key"
    assert seen[0][2]["systemInstruction"]["parts"][0]["text"] == "system"
    second = seen[1][2]["contents"]
    assert second[1] == {"role": "model", "parts": [{"functionCall": {"name": "get_dashboard", "args": {"period_days": 7}}, "thoughtSignature": "sig-123"}]}
    assert second[2]["parts"][0]["functionResponse"] == {"name": "get_dashboard", "response": {"result": {"revenue": 1500}}}


def test_falls_back_to_lighter_model_when_rate_limited(monkeypatch):
    def handler(req):
        if "main-model" in req.url.path:
            return httpx.Response(429, json={"error": {"status": "RESOURCE_EXHAUSTED"}})
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Hello"}]}}]})

    _fake(monkeypatch, handler)
    reply, _, model = asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
    assert (reply, model) == ("Hello", "lite-model")


def test_both_models_rate_limited(monkeypatch):
    _fake(monkeypatch, lambda req: httpx.Response(429))
    with pytest.raises(GeminiBusy):
        asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))


def test_provider_choice(monkeypatch):
    monkeypatch.setattr(settings, "ai_provider", "auto")
    monkeypatch.setattr(settings, "gemini_api_key", None)
    monkeypatch.setattr(settings, "anthropic_api_key", None)
    assert settings.ai_backend is None
    monkeypatch.setattr(settings, "anthropic_api_key", "a")
    assert settings.ai_backend == "anthropic"
    monkeypatch.setattr(settings, "gemini_api_key", "g")
    assert settings.ai_backend == "gemini"
    monkeypatch.setattr(settings, "ai_provider", "anthropic")
    assert settings.ai_backend == "anthropic"


def test_key_is_cleaned_and_unknown_models_are_replaced(monkeypatch):
    seen = []

    def handler(req):
        seen.append((req.method, req.url.path, req.headers.get("x-goog-api-key")))
        if req.method == "GET":
            return httpx.Response(200, json={"models": [
                {"name": "models/gemini-9-pro", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-4.1-flash-image", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-4.1-flash-preview", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-4.1-flash", "supportedGenerationMethods": ["generateContent", "countTokens"]},
                {"name": "models/gemini-3.5-flash", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/text-embedding-9", "supportedGenerationMethods": ["embedContent"]},
            ]})
        if "gemini-4.1-flash:" in req.url.path:
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Fine"}]}}]})
        return httpx.Response(404, json={"error": {"code": 404, "status": "NOT_FOUND", "message": "models/x is not found"}})

    _fake(monkeypatch, handler)
    monkeypatch.setattr(settings, "gemini_api_key", '  "test-key"\n')
    monkeypatch.setattr(ai_gemini, "_discovered", None)
    reply, _, model = asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
    assert (reply, model) == ("Fine", "gemini-4.1-flash")
    assert {k for _, _, k in seen} == {"test-key"}
    assert [p for m, p, _ in seen if m == "POST"][:2] == ["/v1beta/models/main-model:generateContent", "/v1beta/models/lite-model:generateContent"]


def test_refused_key_is_reported_as_such(monkeypatch):
    _fake(monkeypatch, lambda req: httpx.Response(400, json={"error": {"code": 400, "status": "INVALID_ARGUMENT",
        "message": "API key not valid. Please pass a valid API key.", "details": [{"reason": "API_KEY_INVALID"}]}}))
    with pytest.raises(ai_gemini.GeminiKeyRejected) as exc:
        asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
    assert "API_KEY_INVALID" in str(exc.value)


def test_other_errors_carry_googles_reason(monkeypatch):
    _fake(monkeypatch, lambda req: httpx.Response(400, json={"error": {"code": 400, "status": "FAILED_PRECONDITION",
        "message": "User location is not supported for the API use."}}))
    with pytest.raises(ai_gemini.GeminiError) as exc:
        asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
    assert "FAILED_PRECONDITION" in str(exc.value) and "location" in str(exc.value)


HIGH_DEMAND = {"error": {"code": 503, "status": "UNAVAILABLE",
               "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."}}


def test_high_demand_is_retried_once(monkeypatch):
    calls = []

    def handler(req):
        calls.append(req.url.path)
        if len(calls) == 1:
            return httpx.Response(503, json=HIGH_DEMAND)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Reorder rice."}]}}]})

    _fake(monkeypatch, handler)
    reply, _, model = asyncio.run(gemini_chat("s", [{"role": "user", "content": "reorder?"}], TOOLS, None, 6))
    assert (reply, model) == ("Reorder rice.", "main-model") and len(calls) == 2


def test_high_demand_everywhere_moves_to_other_models(monkeypatch):
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json={"models": [{"name": "models/gemini-3.5-flash", "supportedGenerationMethods": ["generateContent"]}]})
        if "gemini-3.5-flash:" in req.url.path:
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "OK"}]}}]})
        return httpx.Response(503, json=HIGH_DEMAND)

    _fake(monkeypatch, handler)
    reply, _, model = asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
    assert (reply, model) == ("OK", "gemini-3.5-flash")


def test_high_demand_on_every_model_is_reported_busy(monkeypatch):
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json={"models": []})
        return httpx.Response(503, json=HIGH_DEMAND)

    _fake(monkeypatch, handler)
    with pytest.raises(GeminiBusy):
        asyncio.run(gemini_chat("s", [{"role": "user", "content": "hi"}], TOOLS, None, 6))
