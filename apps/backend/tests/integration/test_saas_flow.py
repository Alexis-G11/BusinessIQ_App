"""End-to-end API flow against a real PostgreSQL database.

Skipped unless INTEGRATION_DATABASE=1 and DATABASE_URL points at a disposable,
fully migrated database (alembic upgrade head). Supabase is not contacted: the
token check is replaced by a fixed identity, everything else is the real app.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_full_business_flow():
    asyncio.run(_scenario())


async def _scenario():
    import httpx
    from sqlalchemy import select, text

    from app.auth import AuthPayload, get_auth_payload
    from app.database import AsyncSessionLocal, engine
    from app.main import app
    from app.models.organization import Organization
    from app.models.role import Role, UserRole
    from app.models.user import OrganizationUser, User
    from app.routers.assistant import run_tool
    from app.permissions import OrgContext
    from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts
    from scripts.seed_roles import seed

    await seed()
    identity = {"payload": None}
    app.dependency_overrides[get_auth_payload] = lambda: identity["payload"]

    async def make_owner(business: str):
        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            user = User(
                id=uuid.uuid4(),
                full_name="Test Owner",
                email=f"{uuid.uuid4().hex}@example.com",
                phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}",
                phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None),
            )
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            org = Organization(plan="full", 
                name=business, currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                subscription_status="trialing", trial_started_at=now - timedelta(days=60),
                trial_ends_at=now - timedelta(days=30),  # expired: free mode must still allow access
            )
            db.add_all([user, org])
            await db.flush()
            db.add(OrganizationUser(organization_id=org.id, user_id=user.id, is_owner=True))
            db.add(UserRole(user_id=user.id, organization_id=org.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, org.id, commit=False)
            await db.commit()
            return user.id, org.id

    user_a, org_a = await make_owner("Kigali Mini Market")
    user_b, org_b = await make_owner("Other Shop")

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        def as_user(user_id, org_id, aal="aal1"):
            identity["payload"] = AuthPayload(user_id=user_id, email=None, aal=aal)
            return {"X-Organization-Id": str(org_id)}

        h = as_user(user_a, org_a)

        # --- Public config & free access
        cfg = (await client.get("/api/v1/config")).json()
        assert cfg["billing_enabled"] is False
        status = (await client.get("/api/v1/billing/status", headers=h)).json()
        assert status["free_access"] is True and status["has_access"] is True

        # --- Bulk import with opening stock, categories, messy numbers, bad rows
        rows = [
            {"row_number": 2, "name": "Sugar 1kg", "sku": "SUG-1", "barcode": "6001000000017", "category": "Groceries",
             "cost_price": "1,500", "selling_price": "1,800", "opening_stock": "40", "reorder_level": "10"},
            {"row_number": 3, "name": "Rice 5kg", "sku": "RIC-5", "category": "groceries",
             "cost_price": "6000", "selling_price": "RWF 7 200", "opening_stock": "3", "reorder_level": "5"},
            {"row_number": 4, "name": "Soap", "sku": "SOA-1", "barcode": "6001000000024", "cost_price": "400",
             "selling_price": "600", "opening_stock": "0"},
            {"row_number": 5, "name": "", "selling_price": "1"},
            {"row_number": 6, "name": "Duplicate SKU", "sku": "sug-1", "selling_price": "5"},
            {"row_number": 7, "name": "Bad price", "selling_price": "12.5"},
        ]
        r = await client.post("/api/v1/products/import", json={"rows": rows},
                              headers={**h, "Idempotency-Key": "batch-1"})
        assert r.status_code == 200, r.text
        out = r.json()
        assert (out["created"], out["updated"], out["skipped"]) == (3, 0, 0)
        assert {e["row_number"] for e in out["errors"]} == {5, 6, 7}
        assert out["opening_stock_units"] == 43
        assert out["opening_stock_value_cents"] == 40 * 150000 + 3 * 600000

        # Retrying the same batch never duplicates
        r = await client.post("/api/v1/products/import", json={"rows": rows},
                              headers={**h, "Idempotency-Key": "batch-1"})
        assert r.json()["created"] == 0 and r.json()["skipped"] == 3

        # A later file updates prices by barcode without touching stock
        r = await client.post("/api/v1/products/import", json={"rows": [
            {"row_number": 2, "name": "Sugar 1kg (new pack)", "barcode": "6001000000017", "selling_price": "1900", "opening_stock": "999"},
        ]}, headers={**h, "Idempotency-Key": "batch-2"})
        assert r.json()["updated"] == 1 and r.json()["warnings"]

        sugar = (await client.get("/api/v1/products/lookup", params={"code": "6001000000017"}, headers=h)).json()
        assert sugar["name"] == "Sugar 1kg (new pack)" and sugar["stock_quantity"] == 40
        assert sugar["selling_price_cents"] == 190000
        rice = (await client.get("/api/v1/products/lookup", params={"code": "ric-5"}, headers=h)).json()
        assert (await client.get("/api/v1/products/count", headers=h)).json()["count"] == 3

        # Opening stock is on the balance sheet and the books balance
        today = (await client.get("/api/v1/analytics/dashboard", headers=h)).json()["period_end"]
        bs = (await client.get("/api/v1/reports/balance-sheet", params={"as_of": today}, headers=h)).json()
        assert bs["is_balanced"] is True
        assert float(bs["total_assets"]) == 40 * 1500 + 3 * 6000

        # --- Sell on credit to a customer, then take a payment
        customer = (await client.post("/api/v1/customers", json={"name": "Jean"}, headers=h)).json()
        r = await client.post("/api/v1/sales", json={
            "customer_id": customer["id"],
            "items": [{"product_id": sugar["id"], "quantity": 5}, {"product_id": rice["id"], "quantity": 1}],
            "payments": [{"method": "mobile_money", "amount_cents": 500000}],
        }, headers={**h, "Idempotency-Key": "sale-1"})
        assert r.status_code == 201, r.text
        sale_total = 5 * 190000 + 720000  # cents
        dash1 = (await client.get("/api/v1/analytics/dashboard", headers=h)).json()
        assert dash1["kpis"]["revenue"] == sale_total / 100
        assert dash1["kpis"]["receivables"] == (sale_total - 500000) / 100
        assert dash1["kpis"]["today_sales_count"] == 1
        assert dash1["top_products"][0]["name"].startswith("Sugar")

        r = await client.post("/api/v1/payments/customer", json={
            "customer_id": customer["id"], "amount_cents": 300000, "method": "cash",
        }, headers={**h, "Idempotency-Key": "pay-1"})
        assert r.status_code == 201, r.text
        dash2 = (await client.get("/api/v1/analytics/dashboard", headers=h)).json()
        assert dash2["kpis"]["receivables"] == (sale_total - 800000) / 100  # updated immediately
        assert dash2["kpis"]["cash_balance"] == dash1["kpis"]["cash_balance"] + 3000
        assert {m["method"] for m in dash2["payment_methods"]} == {"mobile_money", "cash"}
        assert dash2["insights"]
        # Category ranking adds up exactly to ledger revenue; the filter narrows it
        cats = {c["name"]: c for c in dash2["category_breakdown"]}
        assert round(sum(c["revenue"] for c in cats.values()), 2) == dash2["kpis"]["revenue"]
        groceries_id = cats["Groceries"]["category_id"]
        dash_g = (await client.get("/api/v1/analytics/dashboard", params={"category_id": groceries_id}, headers=h)).json()
        assert dash_g["category"]["name"] == "Groceries"
        assert dash_g["kpis"]["revenue"] == cats["Groceries"]["revenue"]
        assert dash_g["kpis"]["gross_profit"] == cats["Groceries"]["gross_profit"]
        assert len(dash_g["sparklines"]["revenue"]) > 0 and dash_g["trend"]
        assert dash2["kpis"]["cash_balance"] == dash2["sparklines"]["cash_balance"][-1]
        assert dash2["data_quality"]["products_missing_cost"] == 0
        r = await client.get("/api/v1/analytics/dashboard", params={"from": "2026-01-10", "to": "2026-01-01"}, headers=h)
        assert r.status_code == 422

        # --- Low-stock alerts: rice is at 2 with reorder level 5
        alerts = (await client.get("/api/v1/analytics/alerts", headers=h)).json()
        names = {i["name"]: i for i in alerts["items"]}
        assert "Rice 5kg" in names and names["Rice 5kg"]["severity"] == "low_stock"
        assert names["Rice 5kg"]["suggested_reorder"] > 0
        assert "Soap" in names and names["Soap"]["severity"] == "out_of_stock"

        # --- Assistant tools run against real data, scoped to this business
        async with AsyncSessionLocal() as db:
            ctx = OrgContext(
                user=await db.get(User, user_a), organization_id=org_a, is_owner=True,
                permissions=frozenset(), phone_verified=True, subscription_status="trialing",
                trial_ends_at=None, currency="rwf", currency_exponent=0,
            )
            for name, args in [
                ("get_dashboard", {"period_days": 30}),
                ("get_income_statement", {"from_date": today, "to_date": today}),
                ("get_balance_sheet", {"as_of": today}),
                ("get_sales_summary", {"from_date": today, "to_date": today, "group_by": "month"}),
                ("get_stock_alerts", {}),
                ("search_products", {"query": "sugar"}),
            ]:
                result = await run_tool(name, args, ctx, db)
                assert "error" not in result, (name, result)
            found = await run_tool("search_products", {"query": "sugar"}, ctx, db)
            assert found["products"][0]["stock"] == 35
        r = await client.post("/api/v1/assistant/chat", json={"messages": [{"role": "user", "content": "hi"}]}, headers=h)
        assert r.status_code == 503  # no API key configured in tests

        # Tool loop with a fake Claude: asks for the dashboard, then answers from it.
        import app.routers.assistant as assistant_mod
        from app.config import settings as live_settings

        class Block:
            def __init__(self, **kw):
                self.__dict__.update(kw)
            def model_dump(self, exclude_none=True):
                return dict(self.__dict__)

        class Resp:
            def __init__(self, stop_reason, content):
                self.stop_reason, self.content = stop_reason, content

        seen = []

        class FakeMessages:
            async def create(self, **kwargs):
                seen.append(kwargs)
                if len(seen) == 1:
                    return Resp("tool_use", [
                        Block(type="text", text="Let me check."),
                        Block(type="tool_use", id="tu_1", name="get_dashboard", input={"period_days": 30}),
                    ])
                tool_result = kwargs["messages"][-1]["content"][0]
                assert tool_result["type"] == "tool_result" and tool_result["tool_use_id"] == "tu_1"
                assert '"revenue": 16700.0' in tool_result["content"]
                return Resp("end_turn", [Block(type="text", text="Revenue for the last 30 days was RWF 16,700.")])

        class FakeClient:
            messages = FakeMessages()

        old_client, old_key, old_limit = assistant_mod._client, live_settings.anthropic_api_key, live_settings.ai_daily_message_limit
        assistant_mod._client = lambda: FakeClient()
        live_settings.anthropic_api_key = "test"
        live_settings.ai_daily_message_limit = 2
        try:
            r = await client.post("/api/v1/assistant/chat", json={"messages": [{"role": "user", "content": "How much did I sell?"}]}, headers=h)
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["reply"].startswith("Revenue for the last 30 days")
            assert body["tools_used"] == [{"name": "get_dashboard", "input": {"period_days": 30}}]
            assert body["messages_remaining_today"] == 1
            assert "Kigali Mini Market" in seen[0]["system"] and seen[0]["tools"]
            assistant_turn = seen[1]["messages"][1]
            assert assistant_turn["role"] == "assistant" and assistant_turn["content"][1]["type"] == "tool_use"
            seen.clear()
            await client.post("/api/v1/assistant/chat", json={"messages": [{"role": "user", "content": "again"}]}, headers=h)
            r = await client.post("/api/v1/assistant/chat", json={"messages": [{"role": "user", "content": "third"}]}, headers=h)
            assert r.status_code == 429  # daily limit of 2 reached
        finally:
            assistant_mod._client, live_settings.anthropic_api_key, live_settings.ai_daily_message_limit = old_client, old_key, old_limit

        # --- Tenant isolation
        hb = as_user(user_b, org_b)
        assert (await client.get("/api/v1/products/lookup", params={"code": "SUG-1"}, headers=hb)).status_code == 404
        assert (await client.get("/api/v1/products/count", headers=hb)).json()["count"] == 0
        bad = as_user(user_b, org_a)
        assert (await client.get("/api/v1/analytics/dashboard", headers=bad)).status_code == 403

        # --- MFA: once enabled, password-only (aal1) sessions are refused
        async with AsyncSessionLocal() as db:
            await db.execute(text("update users set mfa_enabled = true where id = :id"), {"id": user_a})
            await db.commit()
        h = as_user(user_a, org_a, aal="aal1")
        assert (await client.get("/api/v1/analytics/dashboard", headers=h)).status_code == 401
        h = as_user(user_a, org_a, aal="aal2")
        assert (await client.get("/api/v1/analytics/dashboard", headers=h)).status_code == 200

        # --- Account without a business: creates one in its own currency after sign-in
        async with AsyncSessionLocal() as db:
            new_user = User(
                id=uuid.uuid4(), full_name="New Owner", email=f"{uuid.uuid4().hex}@example.com",
                phone_number=f"+4915{uuid.uuid4().int % 10**9:09d}",
                phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None),
            )
            db.add(new_user)
            await db.commit()
        identity["payload"] = AuthPayload(user_id=new_user.id, email=None, aal="aal1")
        assert (await client.get("/api/v1/organizations")).json() == []
        r = await client.post("/api/v1/organizations", json={
            "name": "Berlin Bakery", "country": "DE", "currency": "eur", "timezone": "Europe/Berlin",
        })
        assert r.status_code == 201, r.text
        berlin = r.json()["organization"]
        assert berlin["currency"] == "eur" and berlin["currency_exponent"] == 2
        hb2 = {"X-Organization-Id": berlin["id"]}
        # New businesses start on Simple Business; this one moves to Full for the balance sheet below.
        assert (await client.get("/api/v1/billing/status", headers=hb2)).json()["effective_plan"] == "simple"
        assert (await client.post("/api/v1/billing/plan", headers=hb2, json={"plan": "full"})).status_code == 200
        r = await client.post("/api/v1/products", json={
            "name": "Croissant", "selling_price_cents": 1500, "cost_price_cents": 650,
            "reorder_level": 12, "initial_stock": 40,
        }, headers={**hb2, "Idempotency-Key": "croissant"})
        assert r.status_code == 201, r.text
        assert r.json()["stock_quantity"] == 40
        day = (await client.get("/api/v1/analytics/data-check", headers=hb2)).json()["as_of"]
        bs = (await client.get("/api/v1/reports/balance-sheet", params={"as_of": day}, headers=hb2)).json()
        assert bs["is_balanced"] and float(bs["total_assets"]) == 40 * 6.5
        r = await client.post("/api/v1/organizations", json={"name": "Kuwait Shop", "currency": "kwd"})
        assert r.status_code == 422  # three-decimal currencies are not offered

    app.dependency_overrides.clear()
    await engine.dispose()
