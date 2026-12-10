"""Pilot monitor: problems are recorded scrubbed and only the owner sees the overview."""
import asyncio
import os
import uuid
from datetime import datetime, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_pilot_monitor():
    async def run():
        import httpx
        from sqlalchemy import select, delete
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.monitor import AppProblem
        from app.models.organization import Organization
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async def make_business(name):
            async with AsyncSessionLocal() as db:
                owner = await db.scalar(select(Role).where(Role.name == "owner"))
                u = User(id=uuid.uuid4(), full_name=f"{name} owner", email=f"m{uuid.uuid4().hex[:10]}@example.com",
                         phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}",
                         phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
                o = Organization(plan="full", name=name, currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                                 subscription_status="trialing", country="RW")
                db.add_all([u, o]); await db.flush()
                db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
                db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
                await seed_default_chart_of_accounts(db, o.id, commit=False)
                await db.commit()
                return u, o

        ua, oa = await make_business("Monitor Shop A")
        ub, ob = await make_business("Monitor Shop B")
        who = {"user": ua}
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=who["user"].id, email=who["user"].email, aal="aal1")
        old_admins = settings.platform_admin_emails

        async def boom():
            raise RuntimeError("insert failed for jane@example.com amount 1,500,000 [SQL: INSERT INTO x] [parameters: ('Rice', 150000)]")
        app.add_api_route("/api/v1/_test_boom", boom, methods=["GET"])
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t", timeout=60) as c:
                HA = {"X-Organization-Id": str(oa.id), "Idempotency-Key": uuid.uuid4().hex}
                await c.post("/api/v1/products", json={"name": "Rice", "selling_price_cents": 1500, "cost_price_cents": 1000, "initial_stock": 5}, headers=HA)
                for _ in range(2):
                    r = await c.get("/api/v1/_test_boom", headers={"X-Organization-Id": str(oa.id)})
                    assert r.status_code == 500 and r.json() == {"detail": "Internal server error"}

                r = await c.post("/api/v1/monitor/problems", json={"organization_id": str(oa.id), "problems": [
                    {"where": "/sales/new", "kind": "TypeError", "message": "Cannot read x of undefined for jane@example.com", "count": 3}]})
                assert r.status_code == 202, r.text
                # Shop A's owner can't attach a report to Shop B.
                r = await c.post("/api/v1/monitor/problems", json={"organization_id": str(ob.id), "problems": [{"where": "/x", "kind": "Spoof", "message": "m"}]})
                assert r.status_code == 202

                async with AsyncSessionLocal() as db:
                    rows = (await db.execute(select(AppProblem).where(AppProblem.kind.in_(["RuntimeError", "TypeError", "Spoof"])))).scalars().all()
                by = {p.kind: p for p in rows}
                crash = by["RuntimeError"]
                assert crash.source == "server" and crash.where == "GET /api/v1/_test_boom" and crash.count == 2
                assert crash.organization_id == oa.id
                assert "jane" not in crash.message and "1,500" not in crash.message and "Rice" not in crash.message and "SQL" not in crash.message
                assert by["TypeError"].count == 3 and by["TypeError"].organization_id == oa.id and "jane" not in by["TypeError"].message
                assert by["Spoof"].organization_id is None

                # Not an admin: refused.
                settings.platform_admin_emails = "someone-else@example.com"
                assert (await c.get("/api/v1/admin/pilot")).status_code == 403
                settings.platform_admin_emails = ua.email
                r = await c.get("/api/v1/admin/pilot")
                assert r.status_code == 200, r.text
                d = r.json()
                shops = {s["name"]: s for s in d["shops"]}
                a, b = shops["Monitor Shop A"], shops["Monitor Shop B"]
                assert a["status"] == "active" and a["products"] == 1 and a["members"] == 1
                assert a["errors_last_7_days"] >= 5
                assert b["status"] == "not started"
                assert any("first sale" in t for t in a["to_fix"])
                assert any(p["shop"] == "Monitor Shop A" and p["kind"] == "RuntimeError" for p in d["problems"])
        finally:
            settings.platform_admin_emails = old_admins
            app.router.routes = [r for r in app.router.routes if getattr(r, "path", "") != "/api/v1/_test_boom"]
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
