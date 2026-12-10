"""Data check against a real database: a new shop, then one with pricing mistakes.
"""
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



def test_data_check_names_the_problems():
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
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                r = (await c.get("/api/v1/analytics/data-check", headers=H)).json()
                fix = {x["key"] for x in r["checks"] if x["status"] == "fix"}
                assert {"products", "sales"} <= {c["key"] for c in r["checks"] if c["status"] == "info"}, r

                await c.post("/api/v1/products", json={"name": "Rice 25kg", "selling_price_cents": 2500, "cost_price_cents": 2000, "initial_stock": 20}, headers=K())
                soap = (await c.post("/api/v1/products", json={"name": "Soap", "selling_price_cents": 300, "initial_stock": 1}, headers=K())).json()
                await c.post("/api/v1/products", json={"name": "Oil 1L", "selling_price_cents": 900, "cost_price_cents": 1200, "initial_stock": 5}, headers=K())
                s = await c.post("/api/v1/sales", json={"items": [{"product_id": soap["id"], "quantity": 1}],
                                                        "payments": [{"method": "cash", "amount_cents": 300}]}, headers=K())
                assert s.status_code == 201, s.text

                r = await c.get("/api/v1/analytics/data-check", headers=H)
                assert r.status_code == 200, r.text
                r = r.json()
                by = {x["key"]: x for x in r["checks"]}
                assert by["products"]["status"] == "ok"
                assert by["cost_price"]["status"] == "fix" and "Soap" in by["cost_price"]["detail"]
                assert by["below_cost"]["status"] == "fix" and "Oil 1L" in by["below_cost"]["detail"]
                assert by["stock_count"]["status"] == "info"
                assert "negative_stock" not in by
                assert r["readiness"]["forecast_ready"] is False
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
