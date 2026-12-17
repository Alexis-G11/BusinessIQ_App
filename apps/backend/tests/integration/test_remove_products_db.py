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


def test_undo_an_upload_and_remove_products(monkeypatch):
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
                from app.models.accounting import Account, JournalEntry, JournalLine
                from sqlalchemy import func

                async def inventory_balance():
                    async with AsyncSessionLocal() as db:
                        return await db.scalar(select(func.coalesce(func.sum(JournalLine.debit - JournalLine.credit), 0))
                            .join(Account, Account.id == JournalLine.account_id)
                            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                            .where(Account.organization_id == o.id, Account.account_code == "1200", JournalEntry.status == "posted"))

                rows = [{"row_number": i + 1, "name": n, "selling_price": "1000", "cost_price": "600", "opening_stock": "10"}
                        for i, n in enumerate(["Wrong A", "Wrong B", "Wrong C"])]
                h = K()
                r = await c.post("/api/v1/products/import", headers=h, json={"rows": rows})
                assert r.status_code == 200 and r.json()["created"] == 3, r.text
                batch = r.json()["batch_id"]
                assert batch == h["Idempotency-Key"]
                assert float(await inventory_balance()) == 18000.0   # 3 x 10 x RWF 600

                # Sell one, so it has history and must be kept (hidden), not deleted.
                async with AsyncSessionLocal() as db:
                    sold = await db.scalar(select(Product).where(Product.organization_id == o.id, Product.name == "Wrong C"))
                r = await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": str(sold.id), "quantity": 1}],
                                                                     "payments": [{"method": "cash", "amount_cents": 100000}]})
                assert r.status_code in (200, 201), r.text

                r = await c.post("/api/v1/products/remove", headers=H, json={"batch_id": batch})
                assert r.status_code == 200, r.text
                out = r.json()
                assert out["deleted"] == 2 and out["archived"] == 1 and out["kept_names"] == ["Wrong C"]
                async with AsyncSessionLocal() as db:
                    names = {p.name: p.is_active for p in (await db.execute(select(Product).where(Product.organization_id == o.id))).scalars()}
                assert "Wrong A" not in names and "Wrong B" not in names and names["Wrong C"] is False
                # The removed opening stock left the books: only Wrong C's 9 units remain (9 x RWF 600).
                assert float(await inventory_balance()) == 5400.0
                # Removing again finds nothing to delete.
                r = await c.post("/api/v1/products/remove", headers=H, json={"batch_id": batch})
                assert r.status_code == 200 and r.json()["deleted"] == 0

                # A big file: 2,400 products saved in two batches that share one upload_id. Listed as ONE upload
                # and undone in ONE call.
                import time
                big = [{"row_number": i + 1, "name": f"Chair model {i:04d}", "selling_price": "5000",
                        "cost_price": "3000", "opening_stock": "2"} for i in range(2400)]
                keys = []
                for part in (big[:1200], big[1200:]):
                    h = K(); keys.append(h["Idempotency-Key"])
                    r = await c.post("/api/v1/products/import", headers=h, json={
                        "rows": [{**x, "row_number": j + 1} for j, x in enumerate(part)],
                        "upload_id": "file-1", "file_name": "chairs.xlsx", "source": "file"})
                    assert r.status_code == 200 and r.json()["created"] == 1200, r.text
                r = await c.get("/api/v1/products/uploads", headers=H)
                assert r.status_code == 200, r.text
                ups = r.json()["uploads"]
                assert ups[0]["products"] == 2400 and ups[0]["file_name"] == "chairs.xlsx"
                assert sorted(ups[0]["batches"]) == sorted(keys)
                before = float(await inventory_balance())
                t = time.monotonic()
                r = await c.post("/api/v1/products/remove", headers=H, json={"batch_ids": ups[0]["batches"]})
                took = time.monotonic() - t
                assert r.status_code == 200 and r.json()["deleted"] == 2400, r.text
                assert took < 15, took
                assert float(await inventory_balance()) == before - 2400 * 2 * 3000
                r = await c.get("/api/v1/products/uploads", headers=H)
                assert all(u["file_name"] != "chairs.xlsx" for u in r.json()["uploads"])
                print(f"removed 2,400 products in {took:.2f}s")
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
