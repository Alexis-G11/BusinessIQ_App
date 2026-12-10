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


def test_receiving_and_automatic_alerts(monkeypatch):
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
                sup = (await c.post("/api/v1/suppliers", json={"name": "Kigali Bakery"}, headers=K())).json()["id"]
                r = await c.post("/api/v1/stock/orders", headers=K(), json={
                    "supplier_id": sup, "expected_date": today.isoformat(),
                    "items": [{"product_id": ids["bread"], "quantity": 10}, {"product_id": ids["milk"], "quantity": 5}]})
                assert r.status_code == 201, r.text
                p = (await c.get("/api/v1/stock/pending", headers=H)).json()
                bread_item = next(i for i in p["items"] if i["product_id"] == ids["bread"])
                milk_item = next(i for i in p["items"] if i["product_id"] == ids["milk"])

                # Automatic, no setup: the owner's email and the business phone get one message.
                res = await check()
                assert res["status"] == "sent" and res["email"] == "sent" and res["sms"] == "sent", res
                kinds = {x[0] for x in sent}
                assert kinds == {"email", "sms"}
                email_to = next(x[1] for x in sent if x[0] == "email")
                sms = next(x for x in sent if x[0] == "sms")
                assert u.email in email_to and sms[1] == ["+250788000111"]
                assert "Sugar 1kg: 1 piece left" in sms[2] and "delivery due today" in sms[2]
                # The same events are never sent twice.
                sent.clear()
                assert (await check())["status"] == "nothing" and not sent

                # BIQ-005: 5 on hand, 10 ordered, 7 arrive: 12 on hand, 3 still coming.
                r = await c.post("/api/v1/stock/receive", headers=K(), json={"items": [{"item_id": bread_item["id"], "quantity": 7}]})
                assert r.status_code == 200, r.text
                assert await stock(ids["bread"]) == 12
                p = (await c.get("/api/v1/stock/pending", headers=H)).json()
                left = next(i for i in p["items"] if i["product_id"] == ids["bread"])
                assert left["pending"] == 3 and left["on_hand"] == 12 and left["received"] == 7

                # BIQ-004: stock below zero (sold before it was counted) can still be received.
                r = await c.post("/api/v1/stock/receive", headers=K(), json={"items": [{"item_id": milk_item["id"], "quantity": 5}]})
                assert r.status_code == 200, r.text
                assert await stock(ids["milk"]) == 3, r.text

                # A product that recovers and drops again alerts again; one that stays low does not.
                async with AsyncSessionLocal() as db:
                    s = await db.get(Product, uuid.UUID(ids["sugar"]))
                    s.stock_quantity = 50
                    await db.commit()
                await check()
                async with AsyncSessionLocal() as db:
                    assert not (await db.execute(select(StockAlertLog).where(
                        StockAlertLog.organization_id == o.id, StockAlertLog.kind == "low",
                        StockAlertLog.ref_id == uuid.UUID(ids["sugar"])))).scalars().all()
                    s = await db.get(Product, uuid.UUID(ids["sugar"]))
                    s.stock_quantity = 2
                    await db.commit()
                sent.clear()
                assert (await check())["status"] == "sent"
                assert any("Sugar 1kg" in x[2] for x in sent if x[0] == "sms")

                # Settings show who gets alerts, without anyone switching them on.
                st = (await c.get("/api/v1/stock/alert-settings", headers=H)).json()
                assert st["email_enabled"] and st["sms_enabled"] and st["sends_to_phones"] == ["+250788000111"]
                r = await c.put("/api/v1/stock/alert-settings", headers=H, json={
                    "email_enabled": True, "emails": [], "sms_enabled": True, "phones": ["0788 12"]})
                assert r.status_code == 422
                r = await c.put("/api/v1/stock/alert-settings", headers=H, json={
                    "email_enabled": True, "emails": ["boss@example.com"], "sms_enabled": False, "phones": ["+250 788 123 456"]})
                assert r.status_code == 200 and r.json()["phones"] == ["+250788123456"], r.text
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
