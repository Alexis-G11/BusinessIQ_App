"""Business Health on a real database: no data, then a business that spends more than it earns."""
import asyncio
import os
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(os.environ.get("INTEGRATION_DATABASE") != "1", reason="set INTEGRATION_DATABASE=1")


def test_health_judges_real_records():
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
            u = User(id=uuid.uuid4(), full_name="Health owner", email=f"h{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Loss Shop", currency="usd", currency_exponent=2, timezone="UTC",
                             subscription_status="active", plan="full", country="LR")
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
                r = (await c.get("/api/v1/health", headers=H)).json()
                assert r["overall"]["status"] == "insufficient" and r["provisional"] is True
                assert {d["key"]: d["status"] for d in r["dimensions"]}["profitability"] == "insufficient"

                p = (await c.post("/api/v1/products", headers=K(), json={"name": "Bread", "selling_price_cents": 100,
                                                                     "cost_price_cents": 60, "initial_stock": 10000})).json()
                accts = (await c.get("/api/v1/expense-accounts", headers=H)).json()
                rent_acct = next(a for a in accts if a.get("account_code", a.get("code")) == "6000")
                cat = (await c.post("/api/v1/expense-categories", headers=H, json={"name": "Rent", "account_id": rent_acct["id"]})).json()
                cats = [cat]
                today = datetime.now(timezone.utc).date()
                for back in range(10):  # ten days of small sales and a big rent bill: a loss
                    await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": p["id"], "quantity": 10}],
                                 "payments": [{"method": "cash", "amount_cents": 1000}], "sale_date": (today - timedelta(days=back)).isoformat()})
                rent = await c.post("/api/v1/expenses", headers=K(), json={"category_id": cats[0]["id"], "amount_cents": 50000,
                                   "amount_paid_cents": 50000, "payment_method": "cash", "incurred_at": today.isoformat(), "description": "Rent"})
                assert rent.status_code == 201, rent.text
                assert rent.json().get("reference", "EXP").startswith("EXP") if "reference" in rent.json() else True

                r = (await c.get("/api/v1/health", headers=H)).json()
                prof = next(d for d in r["dimensions"] if d["key"] == "profitability")
                assert prof["status"] == "critical" and "spent more than you earned" in prof["headline"], prof
                assert r["overall"]["status"] == "critical"
                assert any("How" in x or x for x in [prof["rule"]])

                # A target changes how profit is judged; history keeps today's provisional day.
                assert (await c.put("/api/v1/health/targets", headers=H, json={"net_margin": 15, "cash_buffer_days": 45,
                                                                               "supplier_terms_days": 14})).status_code == 200
                r = (await c.get("/api/v1/health", headers=H)).json()
                assert r["targets"]["net_margin"] == 15 and r["targets"]["cash_buffer_days"] == 45
                h = (await c.get("/api/v1/health/history", headers=H)).json()["days"]
                assert h[-1]["day"] == r["as_of"] and h[-1]["final"] is False and h[-1]["overall"] == "critical"
                past = (await c.get(f"/api/v1/health?as_of={(today - timedelta(days=20)).isoformat()}", headers=H)).json()
                assert past["provisional"] is False
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
