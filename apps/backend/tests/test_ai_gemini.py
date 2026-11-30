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
