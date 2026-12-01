"""Google Gemini for the business assistant, over Gemini's REST API (no extra SDK).

Same contract as the Claude path: the model sees the read-only business tools and the
assistant runs them; the model never touches the database. Tool results are passed
back as data.
"""
import asyncio
import json
import logging
import re
from typing import Any, Awaitable, Callable

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
LIST_API = "https://generativelanguage.googleapis.com/v1beta/models"
RETRY_DELAY_SECONDS = 1.5
_SCHEMA_KEYS = {"type", "description", "enum", "properties", "required", "items", "minimum", "maximum", "format"}


class GeminiBusy(Exception):
    """Gemini refused for rate limit or quota (free tier) on every model tried."""


class GeminiKeyRejected(Exception):
    """Google refused the API key (invalid, restricted, or the API not enabled for it)."""


class GeminiError(Exception):
    """Gemini could not be reached or returned an error."""


class _ModelMissing(Exception):
    """This model name isn't available to this key (retired, renamed or not on the plan)."""


def _key() -> str:
    # Keys are often pasted with a stray space, newline or quotes.
    return (settings.gemini_api_key or "").strip().strip("\"'").strip()


def _google_error(r: httpx.Response) -> tuple[str, str]:
    """(status, message) from Google's error body, without the key."""
    try:
        err = r.json().get("error") or {}
    except ValueError:
        return "", r.text[:200]
    reasons = " ".join(str(d.get("reason", "")) for d in err.get("details") or [] if isinstance(d, dict))
    return f"{err.get('status', '')} {reasons}".strip(), str(err.get("message", ""))[:300]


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
    r = await client.post(API.format(model=model), json=body, headers={"x-goog-api-key": _key()})
    if r.status_code < 400:
        return r.json()
    status, message = _google_error(r)
    # Never log the key; Google's message explains model and permission problems.
    logger.warning("Gemini %s returned %s %s: %s", model, r.status_code, status, message)
    if r.status_code == 429 or r.status_code in (500, 502, 503, 504):
        # Rate limit, or Google's model overloaded ("high demand"): temporary, try again or elsewhere.
        raise GeminiBusy(model)
    if r.status_code == 404:
        raise _ModelMissing(model)
    if r.status_code in (401, 403) or "API_KEY" in status or "API key" in message:
        raise GeminiKeyRejected(f"{r.status_code} {status}: {message}")
    raise GeminiError(f"{r.status_code} {status}: {message}")


_discovered: list[str] | None = None
_SKIP = ("image", "tts", "audio", "live", "embedding", "vision", "robotics", "computer-use", "native")


async def _discover_models(client: httpx.AsyncClient) -> list[str]:
    """Ask Google which Flash models this key may use, newest and most stable first."""
    global _discovered
    if _discovered is not None:
        return _discovered
    r = await client.get(LIST_API, params={"pageSize": 200}, headers={"x-goog-api-key": _key()})
    if r.status_code >= 400:
        status, message = _google_error(r)
        if r.status_code in (401, 403) or "API_KEY" in status or "API key" in message:
            raise GeminiKeyRejected(f"{r.status_code} {status}: {message}")
        raise GeminiError(f"listing models: {r.status_code} {status}: {message}")
    names = []
    for m in r.json().get("models") or []:
        name = str(m.get("name", "")).removeprefix("models/")
        if "generateContent" in (m.get("supportedGenerationMethods") or []) and "flash" in name and not any(x in name for x in _SKIP):
            names.append(name)

    def rank(name: str):
        unstable = any(x in name for x in ("preview", "exp"))
        version = [int(n) for n in re.findall(r"\d+", name.split("-flash")[0])] or [0]
        return (0 if name.endswith("-latest") else 1, unstable, [-v for v in version], "lite" in name, name)

    _discovered = sorted(names, key=rank)[:4]
    logger.info("Gemini models available to this key: %s", ", ".join(_discovered) or "none")
    return _discovered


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
    models = [m for m in (settings.gemini_model, settings.gemini_fallback_model) if m]
    model = models[0]

    async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
        for _ in range(max_rounds):
            body["contents"] = contents
            data = None
            busy = False
            tried: set[str] = set()
            queue = models[models.index(model):]
            discovered = False
            while queue:
                candidate_model = queue.pop(0)
                if candidate_model in tried:
                    continue
                tried.add(candidate_model)
                try:
                    try:
                        data = await _generate(client, candidate_model, body)
                    except GeminiBusy:
                        # Overload spikes usually pass within seconds: one short retry first.
                        await asyncio.sleep(RETRY_DELAY_SECONDS)
                        data = await _generate(client, candidate_model, body)
                    model = candidate_model
                    break
                except GeminiBusy:
                    busy = True
                    logger.info("Gemini %s busy; trying the next model", candidate_model)
                except _ModelMissing:
                    logger.info("Gemini model %s is not available to this key", candidate_model)
                if not queue and not discovered:
                    # The configured names don't work (renamed or retired): use what the key offers.
                    # Busy or unavailable everywhere we tried: other models have their own capacity and limits.
                    discovered = True
                    try:
                        queue = [m for m in await _discover_models(client) if m not in tried]
                    except GeminiError:
                        queue = []
                    models = models + [m for m in queue if m not in models]
            if data is None:
                if busy:
                    raise GeminiBusy("all models")
                raise GeminiError("No Gemini model is available to this key")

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


async def gemini_json(system: str, parts: list[dict], schema: dict, max_tokens: int = 1024) -> dict:
    """One structured answer: Gemini fills `schema` (JSON) from `parts` (text and/or audio).

    Same model order as the chat: the configured model, its fallback, then whatever
    Flash models the key offers. Busy models get one short retry before moving on.
    """
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": max_tokens,
            "responseMimeType": "application/json",
            "responseSchema": _schema(schema),
        },
    }
    models = [m for m in (settings.gemini_model, settings.gemini_fallback_model) if m]
    tried: set[str] = set()
    busy = False
    async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
        queue = list(models)
        discovered = False
        while queue or not discovered:
            if not queue:
                discovered = True
                try:
                    queue = [m for m in await _discover_models(client) if m not in tried]
                except GeminiError:
                    queue = []
                if not queue:
                    break
            model = queue.pop(0)
            if model in tried:
                continue
            tried.add(model)
            try:
                try:
                    data = await _generate(client, model, body)
                except GeminiBusy:
                    await asyncio.sleep(RETRY_DELAY_SECONDS)
                    data = await _generate(client, model, body)
            except GeminiBusy:
                busy = True
                continue
            except _ModelMissing:
                continue
            parts_out = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            raw = "".join(p.get("text", "") for p in parts_out if not p.get("thought")).strip()
            try:
                return json.loads(raw)
            except ValueError:
                match = re.search(r"\{.*\}", raw, re.S)
                if match:
                    return json.loads(match.group(0))
                raise GeminiError("Gemini did not return JSON")
    if busy:
        raise GeminiBusy("all models")
    raise GeminiError("No Gemini model is available to this key")
