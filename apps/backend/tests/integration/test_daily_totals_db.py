"""A business that keeps its sales in a POS and gives BusinessIQ daily totals only.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import os
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_daily_totals_and_stock_count_give_correct_profit():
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
            u = User(id=uuid.uuid4(), full_name="Till Owner", email=f"till{uuid.uuid4().hex[:8]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(plan="full", name="Totals Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali", subscription_status="trialing", country="RW")
            db.add_all([u, o])
            await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        today = date.today()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                # Opening stock worth 1,000,000 RWF at cost
                r = await c.post("/api/v1/products/import", json={"rows": [
                    {"row_number": 2, "name": "Mixed goods", "selling_price": "1000", "cost_price": "500", "opening_stock": "2000"}]},
                    headers={**H, "Idempotency-Key": uuid.uuid4().hex})
                assert r.status_code == 200
                product_id = (await c.get("/api/v1/products", params={"limit": 1}, headers=H)).json()[0]["id"]
                # A delivery bought on credit: 300,000 RWF
                supplier = (await c.post("/api/v1/suppliers", json={"name": "Wholesaler"}, headers=H)).json()
                r = await c.post("/api/v1/purchases", json={"supplier_id": supplier["id"], "items": [{"product_id": product_id, "quantity": 600, "unit_cost_cents": 50000}],
                                                            "purchase_date": (today - timedelta(days=3)).isoformat()}, headers={**H, "Idempotency-Key": uuid.uuid4().hex})
                assert r.status_code == 201, r.text

                # Three end-of-day reports
                days = [(today - timedelta(days=3), 250_000, 150_000), (today - timedelta(days=2), 300_000, 200_000), (today - timedelta(days=1), 280_000, 170_000)]
                for d, cash, momo in days:
                    r = await c.post("/api/v1/bookkeeping/daily-totals", json={"day": d.isoformat(), "amounts": [
                        {"method": "cash", "amount_cents": cash * 100}, {"method": "mobile_money", "amount_cents": momo * 100}]}, headers=H)
                    assert r.status_code == 201, r.text
                revenue = sum(c_ + m for _, c_, m in days)

                # Same day twice is refused; delete then re-enter works
                d0 = days[0][0].isoformat()
                dup = await c.post("/api/v1/bookkeeping/daily-totals", json={"day": d0, "amounts": [{"method": "cash", "amount_cents": 100}]}, headers=H)
                assert dup.status_code == 409
                listed = (await c.get("/api/v1/bookkeeping/daily-totals", headers=H)).json()
                assert len(listed) == 3 and {x["total_cents"] for x in listed} == {400_000_00, 500_000_00, 450_000_00}
                first = next(x for x in listed if x["day"] == d0)
                assert first["by_method"] == {"cash": 250_000_00, "mobile_money": 150_000_00}
                assert (await c.delete(f"/api/v1/bookkeeping/daily-totals/{first['id']}", headers=H)).status_code == 204
                assert (await c.delete(f"/api/v1/bookkeeping/daily-totals/{first['id']}", headers=H)).status_code == 404
                r = await c.post("/api/v1/bookkeeping/daily-totals", json={"day": d0, "amounts": [
                    {"method": "cash", "amount_cents": 250_000_00}, {"method": "mobile_money", "amount_cents": 150_000_00}]}, headers=H)
                assert r.status_code == 201
                # Decimals are refused for RWF
                bad = await c.post("/api/v1/bookkeeping/daily-totals", json={"day": today.isoformat(), "amounts": [{"method": "cash", "amount_cents": 150}]}, headers=H)
                assert bad.status_code == 422

                # Month-end count: 650,000 RWF of stock left at cost
                prev = (await c.get("/api/v1/bookkeeping/stock-count", headers=H)).json()
                assert prev["book_value_cents"] == 1_300_000_00 and prev["last_count"] is None
                count = (await c.post("/api/v1/bookkeeping/stock-count", json={"as_of": today.isoformat(), "counted_value_cents": 650_000_00}, headers=H)).json()
                assert count["cost_of_goods_sold_cents"] == 650_000_00   # 1,000,000 + 300,000 - 650,000

                dash = (await c.get("/api/v1/analytics/dashboard", params={"days": 7}, headers=H)).json()
                assert round(dash["kpis"]["revenue"]) == revenue
                assert round(dash["kpis"]["cost_of_goods_sold"]) == 650_000
                assert round(dash["kpis"]["gross_profit"]) == revenue - 650_000
                assert round(dash["kpis"]["cash_balance"]) == revenue   # all takings went to cash / mobile money
                bs = (await c.get("/api/v1/reports/balance-sheet", params={"as_of": today.isoformat()}, headers=H)).json()
                assert bs["is_balanced"] is True
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
