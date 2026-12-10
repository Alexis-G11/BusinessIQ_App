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
                             subscription_status="active", plan="simple", country="RW")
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
                assert st["effective_plan"] == "simple" and "purchases" in st["features"] and "analytics" not in st["features"]
                plans = (await c.get("/api/v1/billing/plans", headers=H)).json()["plans"]
                assert [p["key"] for p in plans] == ["simple", "full"]

                # Simple Business: the eight everyday modules work.
                assert (await c.post("/api/v1/products", json={"name": "Rice", "selling_price_cents": 1500, "initial_stock": 5}, headers=K())).status_code == 201
                for url in ["/api/v1/purchases", "/api/v1/customers", "/api/v1/suppliers", "/api/v1/payments",
                            "/api/v1/expenses", "/api/v1/stock/low", "/api/v1/health"]:
                    r = await c.get(url, headers=H)
                    assert r.status_code == 200, (url, r.status_code, r.text)
                # Full-only modules answer 402, enforced by the API (not just hidden in the menu).
                for method, url in [("GET", "/api/v1/owed/receivables"), ("GET", "/api/v1/reports/balance-sheet?as_of=2026-11-30"),
                                    ("POST", "/api/v1/assistant/chat"), ("GET", "/api/v1/analytics/dashboard")]:
                    r = await c.request(method, url, headers=K(), json={"messages": [{"role": "user", "content": "hi"}]} if method == "POST" else None)
                    assert r.status_code == 402, (url, r.status_code, r.text)
                    assert r.headers.get("x-required-plan") == "full" and "Full Business" in r.json()["detail"]
                # Seats: Simple allows 3 people.
                for e in ("a@example.com", "b@example.com"):
                    assert (await c.post("/api/v1/memberships/invitations", json={"email": e, "role": "employee"}, headers=K())).status_code == 201
                r = await c.post("/api/v1/memberships/invitations", json={"email": "c@example.com", "role": "employee"}, headers=K())
                assert r.status_code == 402, r.text

                # Billing on and no subscription: moving to Full needs the subscription first.
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.subscription_status = "trialing"
                    org.trial_ends_at = datetime.utcnow() + timedelta(days=5); await db.commit()
                r = await c.post("/api/v1/billing/plan", headers=H, json={"plan": "full"})
                assert r.status_code == 402
                # The free pilot (billing off): the owner switches straight away, both ways, and nothing is lost.
                settings.billing_enabled = False
                r = await c.post("/api/v1/billing/plan", headers=H, json={"plan": "full"})
                assert r.status_code == 200 and r.json()["plan"] == "full", r.text
                assert (await c.get("/api/v1/owed/receivables", headers=H)).status_code == 200
                assert (await c.post("/api/v1/billing/plan", headers=H, json={"plan": "simple"})).status_code == 200
                assert (await c.get("/api/v1/owed/receivables", headers=H)).status_code == 402
                assert len((await c.get("/api/v1/products", headers=H)).json()) >= 1   # data kept

                # The BusinessIQ admin can also set a plan.
                settings.platform_admin_emails = u.email
                r = await c.patch(f"/api/v1/admin/organizations/{o.id}/plan", json={"plan": "full", "status": "active"})
                assert r.status_code == 200 and r.json()["plan"] == "full"
        finally:
            settings.billing_enabled, settings.platform_admin_emails = old
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
