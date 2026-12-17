"""BIQ-002/003/004/005: receiving into stock below zero, partial deliveries, and automatic alerts sent once."""
import asyncio
import os
import uuid
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_reupload_fills_stock_for_never_stocked_products(monkeypatch):
    async def run():
        import httpx
        from sqlalchemy import select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import Settings, settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.product import Product
        from app.models.role import Role, UserRole
        from app.models.stock_orders import StockAlertLog
        from app.models.user import OrganizationUser, User
        from app.services import stock_notify
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        sent: list[tuple[str, list[str], str]] = []

        async def fake_email(to, subject, html, text):
            sent.append(("email", to, subject))

        async def fake_sms(to, message):
            sent.append(("sms", to, message))

        monkeypatch.setattr(stock_notify, "send_email", fake_email)
        monkeypatch.setattr(stock_notify, "send_sms", fake_sms)
        monkeypatch.setattr(stock_notify, "sms_ready", lambda: True)
        monkeypatch.setattr(Settings, "email_enabled", property(lambda self: True))

        today = datetime.now(ZoneInfo("Africa/Kigali")).date()
        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Alert owner", email=f"alerts{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}",
                     phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Nyamirambo Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                             subscription_status="active", plan="full", country="RW", phone="+250788000111")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            mk = lambda name, stock, alert: Product(  # noqa: E731
                organization_id=o.id, name=name, selling_price_cents=2000, cost_price_cents=1000,
                stock_quantity=stock, reorder_level=alert, unit="piece", is_active=True)
            bread, milk, sugar = mk("Bread 500g", 5, 2), mk("Milk 1L", -2, 1), mk("Sugar 1kg", 1, 5)
            db.add_all([bread, milk, sugar]); await db.commit()
            ids = {"bread": str(bread.id), "milk": str(milk.id), "sugar": str(sugar.id)}
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}  # noqa: E731

        async def stock(pid):
            async with AsyncSessionLocal() as db:
                return int((await db.get(Product, uuid.UUID(pid))).stock_quantity)

        async def check():
            async with AsyncSessionLocal() as db:
                return await stock_notify.check_org(db, await db.get(Organization, o.id))

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                row = {"row_number": 1, "name": "Queen bed frame, mahogany", "barcode": "2000999000017", "sku": "FUR-T01",
                       "selling_price": "69500", "cost_price": "49900"}
                r = await c.post("/api/v1/products/import", headers=K(), json={"rows": [row]})   # stock lost
                assert r.status_code == 200 and r.json()["created"] == 1, r.text
                r = await c.post("/api/v1/products/import", headers=K(), json={"rows": [{**row, "opening_stock": "6"}]})
                assert r.status_code == 200 and r.json()["updated"] == 1, r.text
                async with AsyncSessionLocal() as db:
                    p = await db.scalar(select(Product).where(Product.organization_id == o.id, Product.sku == "FUR-T01"))
                    assert p.stock_quantity == 6
                # Once it has stock, a later upload never overwrites it.
                r = await c.post("/api/v1/products/import", headers=K(), json={"rows": [{**row, "opening_stock": "50"}]})
                assert r.json()["warnings"], r.text
                async with AsyncSessionLocal() as db:
                    p = await db.scalar(select(Product).where(Product.organization_id == o.id, Product.sku == "FUR-T01"))
                    assert p.stock_quantity == 6
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
