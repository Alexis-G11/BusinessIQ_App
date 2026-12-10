"""The live part of the Analytics page on a real database: pulse, hours, heatmap, recent sales."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_live_analytics_updates_with_each_sale():
    async def run():
        import httpx
        from sqlalchemy import select, update
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.role import Role, UserRole
        from app.models.sales import Sale
        from app.models.user import OrganizationUser, User
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Live owner", email=f"lv{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Live Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                             subscription_status="active", plan="simple", country="RW")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        old = settings.billing_enabled
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                # Simple Business does not include Analytics, even in the free pilot.
                r = await c.get("/api/v1/analytics/live", headers=H)
                assert r.status_code == 402 and r.headers.get("x-required-plan") == "full"
                assert (await c.get("/api/v1/analytics/dashboard", headers=H)).status_code == 402
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.plan = "full"; await db.commit()

                empty = (await c.get("/api/v1/analytics/live", headers=H)).json()
                assert empty["recent_sales"] == [] and sum(empty["today"]["by_hour"]) == 0
                assert len(empty["heatmap"]["revenue"]) == 7 and len(empty["heatmap"]["revenue"][0]) == 24

                p = (await c.post("/api/v1/products", json={"name": "Rice", "selling_price_cents": 1500, "initial_stock": 50}, headers=K())).json()
                today = datetime.now(ZoneInfo("Africa/Kigali")).date()
                sale = await c.post("/api/v1/sales", headers=K(), json={
                    "items": [{"product_id": p["id"], "quantity": 2}],
                    "payments": [{"method": "cash", "amount_cents": 3000}], "sale_date": today.isoformat()})
                assert sale.status_code == 201, sale.text
                # An uploaded / backdated sale: recorded today but for an earlier day.
                old_day = today - timedelta(days=3)
                back = await c.post("/api/v1/sales", headers=K(), json={
                    "items": [{"product_id": p["id"], "quantity": 1}],
                    "payments": [{"method": "cash", "amount_cents": 1500}], "sale_date": old_day.isoformat()})
                assert back.status_code == 201, back.text

                live = (await c.get("/api/v1/analytics/live", headers=H)).json()
                assert live["pulse"] != empty["pulse"]
                hour = live["today"]["current_hour"]
                assert sum(live["today"]["by_hour"]) == 30 and live["today"]["by_hour"][hour] in (0, 30)
                # Money is stored in hundredths: 3000 is 30.00.
                # Only the same-day sale has a real time of day; both count in the total.
                assert live["heatmap"]["timed_sales"] == 1 and live["heatmap"]["total_sales"] == 2
                assert sum(map(sum, live["heatmap"]["revenue"])) == 30
                sold_hour = next(i for i, v in enumerate(live["today"]["by_hour"]) if v)
                assert live["heatmap"]["revenue"][today.weekday()][sold_hour] == 30
                first = live["recent_sales"][0]
                assert first["items"] == 1 and first["first_item"] == "Rice" and first["revenue"] == 15
                assert len(live["recent_sales"]) == 2

                # Same weekday last week appears as the comparison line.
                async with AsyncSessionLocal() as db:
                    await db.execute(update(Sale).where(Sale.id == uuid.UUID(back.json()["id"])).values(
                        sale_date=today - timedelta(days=7),
                        created_at=datetime.utcnow() - timedelta(days=7)))
                    await db.commit()
                live = (await c.get("/api/v1/analytics/live", headers=H)).json()
                assert sum(live["today"]["compare_by_hour"]) == 15
        finally:
            settings.billing_enabled = old
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
