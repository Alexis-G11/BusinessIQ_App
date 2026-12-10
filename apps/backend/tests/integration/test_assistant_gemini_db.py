"""Assistant on Gemini against a real database: tools run scoped to the business."""
import json
import asyncio
import os
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from zoneinfo import ZoneInfo
from datetime import datetime as _dt


def _today():
    # The shop's own day (Monrovia), not the test machine's.
    return _dt.now(ZoneInfo("Africa/Monrovia")).date()


pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)





def test_assistant_with_gemini_uses_the_business_tools():
    async def run():
        import httpx
        from sqlalchemy import select
        from app.auth import AuthPayload, get_auth_payload
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Owner", email=f"lr{uuid.uuid4().hex[:8]}@example.com",
                     phone_number=f"+2317{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(plan="full", name="Check Shop", currency="usd", currency_exponent=2, timezone="Africa/Monrovia",
                             subscription_status="trialing", country="LR")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        try:
            from app.config import settings
            from app.services import ai_gemini
            sent = []
            real = httpx.AsyncClient

            def gemini(req):
                b = json.loads(req.content)
                sent.append(b)
                if len(sent) == 1:
                    return httpx.Response(200, json={"candidates": [{"content": {"parts": [
                        {"functionCall": {"name": "search_products", "args": {"query": "Rice"}}},
                        {"functionCall": {"name": "get_dashboard", "args": {"period_days": 7}}}]}}]})
                return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "You sold 1 bag of Rice."}]}}]})

            def factory(*a, **kw):
                if "transport" not in kw:
                    kw["transport"] = httpx.MockTransport(gemini)
                return real(*a, **kw)

            old = (settings.gemini_api_key, settings.ai_provider, ai_gemini.httpx.AsyncClient)
            settings.gemini_api_key, settings.ai_provider = "test-key", "auto"
            ai_gemini.httpx.AsyncClient = factory
            try:
                async with real(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                    p = (await c.post("/api/v1/products", json={"name": "Rice 25kg", "selling_price_cents": 2500, "cost_price_cents": 2000, "initial_stock": 20}, headers=K())).json()
                    await c.post("/api/v1/sales", json={"items": [{"product_id": p["id"], "quantity": 1}], "payments": [{"method": "cash", "amount_cents": 2500}]}, headers=K())
                    st = (await c.get("/api/v1/assistant/status", headers=H)).json()
                    assert st["enabled"] and st["provider"] == "gemini"
                    r = await c.post("/api/v1/assistant/chat", json={"messages": [{"role": "user", "content": "How is rice selling?"}]}, headers=H)
                    assert r.status_code == 200, r.text
                    out = r.json()
                    assert out["reply"] == "You sold 1 bag of Rice."
                    assert [t["name"] for t in out["tools_used"]] == ["search_products", "get_dashboard"]
                    results = {p["functionResponse"]["name"]: p["functionResponse"]["response"]["result"] for p in sent[1]["contents"][-1]["parts"]}
                    assert results["search_products"]["products"][0]["name"] == "Rice 25kg"
                    assert "revenue" in json.dumps(results["get_dashboard"]).lower()
                    assert "Check Shop" in sent[0]["systemInstruction"]["parts"][0]["text"]
            finally:
                settings.gemini_api_key, settings.ai_provider, ai_gemini.httpx.AsyncClient = old
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
