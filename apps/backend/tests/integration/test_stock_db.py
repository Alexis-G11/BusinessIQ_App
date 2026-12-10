"""Pending arrivals, receiving (one, part, all, all-except, 1,000 at once) and stock alerts on a real database."""
import asyncio
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_pending_arrivals_and_alerts(monkeypatch):
    async def run():
        import httpx
        from sqlalchemy import select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.product import Product
        from app.models.purchases import Purchase
        from app.models.role import Role, UserRole
        from app.models.stock_orders import StockOrder
        from app.models.user import OrganizationUser, User
        from app.services import stock_notify
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        tz = ZoneInfo("Africa/Kigali")
        today = datetime.now(tz).date()
        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Stock owner", email=f"stock{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}",
                     phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Kimironko Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                             subscription_status="active", plan="full", country="RW")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            mk = lambda name, stock, alert, cost=100000: Product(
                organization_id=o.id, name=name, selling_price_cents=cost * 2, cost_price_cents=cost,
                stock_quantity=stock, reorder_level=alert, unit="piece", barcode=None, is_active=True)
            rice, oil, soap = mk("Rice 25kg", 50, 5, 2000000), mk("Cooking oil 5L", 3, 10), mk("Soap bar", 0, 5)
            many = [mk(f"Item {i:04d}", 0, 0, 5000) for i in range(1000)]
            many[7].barcode = "6001234567890"
            db.add_all([rice, oil, soap, *many]); await db.commit()
            ids = {"rice": str(rice.id), "oil": str(oil.id), "soap": str(soap.id)}
            many_ids = [str(p.id) for p in many]
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}

        async def stock(pid):
            async with AsyncSessionLocal() as db:
                return int((await db.get(Product, uuid.UUID(pid))).stock_quantity)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=300) as c:
                sup = (await c.post("/api/v1/suppliers", json={"name": "Kigali Wholesale"}, headers=K())).json()["id"]

                # Rules: credit needs a supplier; the date can't be in the past.
                r = await c.post("/api/v1/stock/orders", headers=K(), json={
                    "expected_date": today.isoformat(), "items": [{"product_id": ids["rice"], "quantity": 1}]})
                assert r.status_code == 422 and "supplier" in r.json()["detail"]
                r = await c.post("/api/v1/stock/orders", headers=K(), json={
                    "supplier_id": sup, "expected_date": (today - timedelta(days=1)).isoformat(),
                    "items": [{"product_id": ids["rice"], "quantity": 1}]})
                assert r.status_code == 422

                # Order A: on credit from the supplier, arriving today.
                ka = K()
                body = {"supplier_id": sup, "expected_date": today.isoformat(),
                        "items": [{"product_id": ids["rice"], "quantity": 10},
                                  {"product_id": ids["oil"], "quantity": 20, "unit_cost_cents": 90000}]}
                a = await c.post("/api/v1/stock/orders", headers=ka, json=body)
                assert a.status_code == 201, a.text
                assert a.json()["reference"] == f"ORD-{today.year}-0001"
                again = await c.post("/api/v1/stock/orders", headers=ka, json=body)  # retry: same order
                assert again.json()["id"] == a.json()["id"]

                p = (await c.get("/api/v1/stock/pending?when=today", headers=H)).json()
                assert p["total"] == 2 and p["counts"]["due_today"] == 2
                assert p["orders"][0]["supplier_name"] == "Kigali Wholesale" and p["orders"][0]["status"] == "due_today"
                oil_item = next(i for i in p["items"] if i["product_id"] == ids["oil"])
                rice_item = next(i for i in p["items"] if i["product_id"] == ids["rice"])
                # Pending is not stock.
                assert await stock(ids["oil"]) == 3
                items = (await c.get("/api/v1/stock/items?q=Cooking", headers=H)).json()["items"]
                assert items[0]["on_hand"] == 3 and items[0]["pending"] == 20 and items[0]["status"] == "low"
                assert items[0]["arrival_status"] == "due_today"

                # The bell says what is due today, and each one opens its item.
                n = (await c.get("/api/v1/stock/notifications", headers=H)).json()
                assert any(x["title"] == "Cooking oil 5L is expected to arrive today" and x["item_id"] == oil_item["id"]
                           for x in n["items"])

                # Part arrived: 5 of 20 oil.
                kr = K()
                r = await c.post("/api/v1/stock/receive", headers=kr, json={"items": [{"item_id": oil_item["id"], "quantity": 5}]})
                assert r.status_code == 200 and r.json()["orders_received"] == [f"ORD-{today.year}-0001"], r.text
                assert await stock(ids["oil"]) == 8
                await c.post("/api/v1/stock/receive", headers=kr, json={"items": [{"item_id": oil_item["id"], "quantity": 5}]})
                assert await stock(ids["oil"]) == 8  # a retry never adds twice
                r = await c.post("/api/v1/stock/receive", headers=K(), json={"items": [{"item_id": oil_item["id"], "quantity": 99}]})
                assert r.json()["problems"] and await stock(ids["oil"]) == 8

                # The rest of order A arrives with one tap per item.
                r = await c.post("/api/v1/stock/receive", headers=K(),
                                 json={"items": [{"item_id": oil_item["id"]}, {"item_id": rice_item["id"]}]})
                assert r.json()["units_still_pending"] == 0
                assert (await stock(ids["oil"]), await stock(ids["rice"])) == (23, 60)
                async with AsyncSessionLocal() as db:
                    order_a = await db.get(StockOrder, uuid.UUID(a.json()["id"]))
                    assert order_a.status == "done"
                    bills = (await db.execute(select(Purchase).where(Purchase.order_id == order_a.id))).scalars().all()
                    assert len(bills) == 2 and all(b.amount_paid_cents == 0 for b in bills)  # owed to the supplier
                    assert sum(b.total_cents for b in bills) == 10 * 2000000 + 20 * 90000

                # Order B: 1,000 products, paid in cash on arrival, due tomorrow.
                kb = K()
                b = await c.post("/api/v1/stock/orders", headers=kb, json={
                    "expected_date": (today + timedelta(days=1)).isoformat(), "pay_method": "cash",
                    "items": [{"product_id": pid, "quantity": 2} for pid in many_ids]})
                assert b.status_code == 201, b.text
                p = (await c.get("/api/v1/stock/pending?when=upcoming&limit=50", headers=H)).json()
                assert p["total"] == 1000 and len(p["item_ids"]) == 1000 and len(p["items"]) == 50
                assert p["orders"][0]["items"] == 1000 and p["orders"][0]["units"] == 2000
                scan = (await c.get("/api/v1/stock/pending?q=6001234567890", headers=H)).json()
                assert scan["total"] == 1 and scan["items"][0]["name"] == "Item 0007"

                # "Receive all except" three that did not come.
                missing = set(p["item_ids"][:3])
                t0 = time.perf_counter()
                r = await c.post("/api/v1/stock/receive", headers=K(),
                                 json={"items": [{"item_id": i} for i in p["item_ids"] if i not in missing]})
                took = time.perf_counter() - t0
                assert r.status_code == 200 and not r.json()["problems"], r.text
                assert r.json()["items_complete"] == 997
                assert took < 30, took
                p = (await c.get("/api/v1/stock/pending?when=upcoming", headers=H)).json()
                assert set(p["item_ids"]) == missing
                async with AsyncSessionLocal() as db:
                    bill = await db.scalar(select(Purchase).where(Purchase.order_id == uuid.UUID(b.json()["id"])))
                    assert bill.total_cents == 997 * 2 * 5000 and bill.amount_paid_cents == bill.total_cents  # paid cash

                # The three: a new date, then the supplier can't bring one, then none.
                nd = (today + timedelta(days=7)).isoformat()
                r = await c.post("/api/v1/stock/pending/change", headers=H, json={"item_ids": list(missing), "new_date": nd})
                assert r.json()["changed"] == 3
                p = (await c.get("/api/v1/stock/pending?when=upcoming", headers=H)).json()
                assert {i["expected_date"] for i in p["items"]} == {nd}
                await c.post("/api/v1/stock/pending/change", headers=H, json={"item_ids": list(missing), "cancel": True})
                async with AsyncSessionLocal() as db:
                    assert (await db.get(StockOrder, uuid.UUID(b.json()["id"]))).status == "done"

                # Running low: soap is out; what is already coming is taken off what to buy.
                await c.post("/api/v1/stock/orders", headers=K(), json={
                    "supplier_id": sup, "expected_date": today.isoformat(),
                    "items": [{"product_id": ids["soap"], "quantity": 3}]})
                low = (await c.get("/api/v1/stock/low", headers=H)).json()
                soap_row = next(i for i in low["items"] if i["product_id"] == ids["soap"])
                assert soap_row["status"] == "out" and soap_row["pending"] == 3

                # Emails: settings, a test, and the once-a-day run.
                r = await c.put("/api/v1/stock/alert-settings", headers=H, json={"email_enabled": True, "emails": ["bad"]})
                assert r.status_code == 422
                r = await c.put("/api/v1/stock/alert-settings", headers=H,
                                json={"email_enabled": True, "emails": ["Owner@Example.com"]})
                assert r.json()["emails"] == ["owner@example.com"]
                sent = []

                async def fake_send(to, subject, html, text):
                    sent.append((to, subject, html, text))
                monkeypatch.setattr(stock_notify, "send_email", fake_send)
                monkeypatch.setattr(settings, "cron_secret", "s3cret")
                monkeypatch.setattr(type(settings), "email_enabled", property(lambda self: True))
                assert (await c.post("/api/v1/stock/alerts/run", headers={"X-Cron-Secret": "nope"})).status_code == 403
                r = await c.post("/api/v1/stock/alerts/run", headers={"X-Cron-Secret": "s3cret"})
                assert r.json().get("sent", 0) >= 1, r.text
                # A sale earlier may already have sent the low-stock event; the run sends what is new.
                mine = [s for s in sent if s[0] == ["owner@example.com"] and "arriving today" in s[1]]
                assert len(mine) == 1, [s[1] for s in sent]
                to, subject, html, text = mine[0]
                assert subject.startswith("Kimironko Shop: ") and "arriving today" in subject
                assert "Soap bar" in html and "Expected to arrive today" in html and "/stock?tab=buy&when=today" in html
                r = await c.post("/api/v1/stock/alerts/run", headers={"X-Cron-Secret": "s3cret"})
                assert len([s for s in sent if s[0] == ["owner@example.com"] and "arriving today" in s[1]]) == 1  # each event is sent once
                r = await c.post("/api/v1/stock/alert-settings/test", headers=H)
                assert r.json()["sent"] is True and len(sent) >= 2

                # A typed order list finds products by barcode, name (any case) or a single close name.
                m = (await c.post("/api/v1/stock/match", headers=H, json={"names": ["6001234567890", "rice 25KG", "Cooking", "Item 00", "Nothing like it"]})).json()["results"]
                assert [r["product"] and r["product"]["name"] for r in m] == ["Item 0007", "Rice 25kg", "Cooking oil 5L", None, None]
                assert [r["several"] for r in m] == [False, False, False, True, False]

                # "Alert me at" changes the traffic light.
                r = await c.patch(f"/api/v1/stock/items/{ids['rice']}/alert-at", headers=H, json={"alert_at": 80})
                assert r.json()["status"] == "low"
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
