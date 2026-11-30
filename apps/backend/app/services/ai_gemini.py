"""Google Gemini for the business assistant, over Gemini's REST API (no extra SDK).

Same contract as the Claude path: the model sees the read-only business tools and the
assistant runs them; the model never touches the database. Tool results are passed
back as data.
"""
import json
import logging
from typing import Any, Awaitable, Callable

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
_SCHEMA_KEYS = {"type", "description", "enum", "properties", "required", "items", "minimum", "maximum", "format"}


class GeminiBusy(Exception):
    """Gemini refused for rate limit or quota (free tier) on every model tried."""


class GeminiError(Exception):
    """Gemini could not be reached or returned an error."""


def _schema(node: Any) -> Any:
    """Keep only the JSON Schema parts Gemini accepts; fold defaults into the description."""
    if isinstance(node, dict):
        out = {k: _schema(v) for k, v in node.items() if k in _SCHEMA_KEYS}
        if k := node.get("default"):
            out["description"] = (out.get("description", "") + f" Default {k}.").strip()
        if "properties" in node:
            out["properties"] = {name: _schema(p) for name, p in node["properties"].items()}
        return out
    if isinstance(node, list):
        return [_schema(x) for x in node]
    return node


def gemini_tools(tools: list[dict]) -> list[dict]:
    return [{"functionDeclarations": [
        {"name": t["name"], "description": t["description"], "parameters": _schema(t["input_schema"])}
        for t in tools
    ]}]


async def _generate(client: httpx.AsyncClient, model: str, body: dict) -> dict:
    r = await client.post(API.format(model=model), json=body, headers={"x-goog-api-key": settings.gemini_api_key or ""})
    if r.status_code == 429:
        raise GeminiBusy(model)
    if r.status_code >= 400:
        # Never log the key; the body explains model/permission problems.
        logger.warning("Gemini %s returned %s: %s", model, r.status_code, r.text[:300])
        raise GeminiError(f"{r.status_code}")
    return r.json()


async def gemini_chat(
    system: str,
    messages: list[dict],
    tools: list[dict],
    run_tool: Callable[[str, dict], Awaitable[str]],
    max_rounds: int,
) -> tuple[str, list[tuple[str, dict]], str]:
    """Run the conversation with tool calls. Returns (reply, tools used, model used)."""
    contents = [
        {"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]}
        for m in messages
    ]
    body: dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": system}]},
        "tools": gemini_tools(tools),
        "generationConfig": {"maxOutputTokens": 2048, "temperature": 0.3},
    }
    used: list[tuple[str, dict]] = []
    models = [settings.gemini_model] + ([settings.gemini_fallback_model] if settings.gemini_fallback_model else [])
    model = models[0]

    async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
        for _ in range(max_rounds):
            body["contents"] = contents
            data = None
            for candidate_model in models[models.index(model):]:
                try:
                    data = await _generate(client, candidate_model, body)
                    model = candidate_model
                    break
                except GeminiBusy:
                    logger.info("Gemini %s rate-limited; trying the next model", candidate_model)
            if data is None:
                raise GeminiBusy("all models")

            candidate = (data.get("candidates") or [{}])[0]
            content = candidate.get("content") or {}
            parts = content.get("parts") or []
            calls = [p["functionCall"] for p in parts if "functionCall" in p]
            if not calls:
                text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
                if not text and candidate.get("finishReason") in {"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT"}:
                    text = "I can't help with that request."
                return text, used, model

            # Send the model's turn back exactly as given (it may carry thought signatures).
            contents.append({"role": "model", "parts": parts})
            responses = []
            for call in calls:
                name, args = call.get("name", ""), dict(call.get("args") or {})
                used.append((name, args))
                result = await run_tool(name, args)
                try:
                    payload = json.loads(result)
                except (TypeError, ValueError):
                    payload = result
                fr: dict[str, Any] = {"name": name, "response": {"result": payload}}
                if call.get("id"):
                    fr["id"] = call["id"]
                responses.append({"functionResponse": fr})
            contents.append({"role": "user", "parts": responses})
    return "", used, model
