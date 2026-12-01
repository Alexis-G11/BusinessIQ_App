"""Plans on a real database: what each plan unlocks, seat limits, and the owner switching a plan."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_plans_lock_and_unlock_features():
    async def run():
        import httpx
        from sqlalchemy import select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Plan owner", email=f"pl{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Plan Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                             subscription_status="active", plan="starter", country="RW")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        old = (settings.billing_enabled, settings.platform_admin_emails)
        settings.billing_enabled = True
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                st = (await c.get("/api/v1/billing/status", headers=H)).json()
                assert st["plan"] == "starter" and st["effective_plan"] == "starter" and "purchases" not in st["features"]
                plans = (await c.get("/api/v1/billing/plans", headers=H)).json()["plans"]
                assert [p["price_usd"] for p in plans] == [5, 12, 19]

                # Starter: core works, locked features answer 402 naming the plan to buy.
                assert (await c.post("/api/v1/products", json={"name": "Rice", "selling_price_cents": 1500, "initial_stock": 5}, headers=K())).status_code == 201
                assert (await c.get("/api/v1/reports/income-statement?from=2026-11-01&to=2026-11-30", headers=H)).status_code == 200
                for method, url, plan in [("GET", "/api/v1/purchases", "growth"), ("GET", "/api/v1/customers", "growth"),
                                          ("GET", "/api/v1/reports/balance-sheet?as_of=2026-11-30", "growth"),
                                          ("POST", "/api/v1/assistant/chat", "pro"), ("GET", "/api/v1/analytics/alerts", "growth")]:
                    r = await c.request(method, url, headers=K(), json={"messages": [{"role": "user", "content": "hi"}]} if method == "POST" else None)
                    assert r.status_code == 402, (url, r.status_code, r.text)
                    assert r.headers.get("x-required-plan") == plan and "/month" in r.json()["detail"]
                # Currencies: none extra on Starter.
                r = await c.post("/api/v1/currencies", json={"currency": "USD", "rate": "1450"}, headers=K())
                assert r.status_code == 402
                # Seats: Starter allows 2 people; the owner + one invite fill it.
                assert (await c.post("/api/v1/memberships/invitations", json={"email": "a@example.com", "role": "employee"}, headers=K())).status_code == 201
                r = await c.post("/api/v1/memberships/invitations", json={"email": "b@example.com", "role": "employee"}, headers=K())
                assert r.status_code == 402 and "2 people" in r.json()["detail"], r.text

                # Only the BusinessIQ owner can switch plans.
                settings.platform_admin_emails = "someone-else@example.com"
                assert (await c.patch(f"/api/v1/admin/organizations/{o.id}/plan", json={"plan": "growth"})).status_code == 403
                settings.platform_admin_emails = u.email
                r = await c.patch(f"/api/v1/admin/organizations/{o.id}/plan", json={"plan": "growth", "status": "active"})
                assert r.status_code == 200 and r.json()["plan"] == "growth"
                assert (await c.get("/api/v1/purchases", headers=H)).status_code == 200
                assert (await c.post("/api/v1/currencies", json={"currency": "USD", "rate": "1450"}, headers=K())).status_code == 201
                assert (await c.post("/api/v1/assistant/chat", headers=K(), json={"messages": [{"role": "user", "content": "hi"}]})).status_code == 402

                # A trial, or billing switched off (the pilot), opens everything.
                await c.patch(f"/api/v1/admin/organizations/{o.id}/plan", json={"plan": "starter", "status": "trialing"})
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.trial_ends_at = datetime.utcnow() + timedelta(days=5); await db.commit()
                assert (await c.get("/api/v1/billing/status", headers=H)).json()["effective_plan"] == "pro"
                assert (await c.get("/api/v1/purchases", headers=H)).status_code == 200
                settings.billing_enabled = False
                await c.patch(f"/api/v1/admin/organizations/{o.id}/plan", json={"plan": "starter", "status": "active"})
                assert (await c.get("/api/v1/purchases", headers=H)).status_code == 200
        finally:
            settings.billing_enabled, settings.platform_admin_emails = old
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
