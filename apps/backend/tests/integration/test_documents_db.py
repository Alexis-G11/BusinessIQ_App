"""Invoices and receipts on a real database, using the owner's own examples."""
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


def test_invoices_receipts_and_installments():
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
            u = User(id=uuid.uuid4(), full_name="Doc owner", email=f"doc{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Nova General Trading", currency="usd", currency_exponent=2, timezone="Africa/Monrovia",
                             subscription_status="active", plan="full", country="LR", phone="+231 77 123 4567",
                             address={"formatted": "Monrovia, Liberia"})
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        year = datetime.now(ZoneInfo("Africa/Monrovia")).year
        today = datetime.now(ZoneInfo("Africa/Monrovia")).date()

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                async def product(name, price):
                    r = await c.post("/api/v1/products", json={"name": name, "selling_price_cents": price, "initial_stock": 50}, headers=K())
                    assert r.status_code == 201, r.text
                    return r.json()["id"]
                shirt, laptop, rice, oil, soap = (await product("Shirt", 2500), await product("Laptop", 100000),
                                                  await product("Bag of rice", 3000), await product("Cooking oil 1 gal", 2000),
                                                  await product("Carton of soap", 1500))
                jean = (await c.post("/api/v1/customers", json={"name": "Jean Doe", "phone": "+231 88 555 0101"}, headers=K())).json()["id"]

                async def sale(items, paid, method="cash", **extra):
                    body = {"items": [{"product_id": p, "quantity": q} for p, q in items],
                            "payments": [{"method": method, "amount_cents": paid}] if paid else [], **extra}
                    r = await c.post("/api/v1/sales", json=body, headers=K())
                    assert r.status_code == 201, r.text
                    return r.json()

                # Walk-in buys a shirt for $25 cash: a receipt, no invoice.
                s1 = await sale([(shirt, 1)], 2500)
                assert s1["receipt_number"] == f"RCT-{year}-0001" and s1["invoice_number"] is None

                # Laptop $1,000, pays $400: an invoice, partially paid, due in 14 days.
                s2 = await sale([(laptop, 1)], 40000, "mobile_money", customer_id=jean)
                assert s2["invoice_number"] == f"INV-{year}-0001" and s2["receipt_number"] is None
                assert s2["due_date"] == (today + timedelta(days=14)).isoformat()
                inv = (await c.get(f"/api/v1/documents/sale/{s2['id']}", headers=H)).json()
                assert inv["title"] == "INVOICE" and inv["status"] == "partial"
                assert (inv["total_cents"], inv["paid_cents"], inv["balance_cents"]) == (100000, 40000, 60000)
                assert inv["business"]["name"] == "Nova General Trading" and "Monrovia, Liberia" in inv["business"]["lines"]
                assert inv["customer"]["name"] == "Jean Doe" and inv["lines"][0]["description"] == "Laptop"

                # Rice, 2 oil, soap = $85, pays nothing today, due in 7 days.
                s3 = await sale([(rice, 1), (oil, 2), (soap, 1)], 0, customer_id=jean, due_date=(today + timedelta(days=7)).isoformat())
                assert s3["invoice_number"] == f"INV-{year}-0002" and s3["total_cents"] == 8500
                assert s3["due_date"] == (today + timedelta(days=7)).isoformat()

                # Jean pays the remaining $600 on the laptop: a payment receipt, and the invoice is Paid.
                p1 = await c.post("/api/v1/payments/customer", headers=K(),
                                  json={"customer_id": jean, "amount_cents": 60000, "method": "cash", "sale_id": s2["id"]})
                assert p1.status_code == 201, p1.text
                rec = (await c.get(f"/api/v1/documents/payment/{p1.json()['id']}", headers=H)).json()
                assert rec["title"] == "PAYMENT RECEIPT" and rec["number"] == f"RCT-{year}-0002"
                assert rec["total_cents"] == 60000 and rec["balance_cents"] == 0
                assert rec["lines"][0]["description"] == f"Payment for invoice INV-{year}-0001"
                inv = (await c.get(f"/api/v1/documents/sale/{s2['id']}", headers=H)).json()
                assert inv["status"] == "paid" and inv["balance_cents"] == 0
                assert [p["amount_cents"] for p in inv["payments"]] == [40000, 60000]
                assert inv["payments"][1]["receipt_number"] == f"RCT-{year}-0002"

                # Installments on the $85: $40, then $45 (final).
                await c.post("/api/v1/payments/customer", headers=K(),
                             json={"customer_id": jean, "amount_cents": 4000, "method": "cash", "sale_id": s3["id"]})
                inst = (await c.get(f"/api/v1/documents/sale/{s3['id']}", headers=H)).json()
                assert inst["status"] == "partial" and inst["balance_cents"] == 4500
                last = await c.post("/api/v1/payments/customer", headers=K(),
                                    json={"customer_id": jean, "amount_cents": 4500, "method": "mobile_money"})
                assert last.status_code == 201  # no sale chosen: goes to the oldest unpaid invoice
                rec = (await c.get(f"/api/v1/documents/payment/{last.json()['id']}", headers=H)).json()
                assert rec["balance_cents"] == 0 and rec["related"][0]["number"] == f"INV-{year}-0002"

                # The list: newest first, with installments told apart from the final payment.
                docs = (await c.get("/api/v1/documents", headers=H)).json()
                assert docs["total"] == 6  # 1 sale receipt + 2 invoices + 3 payment receipts
                by_number = {d["number"]: d for d in docs["rows"]}
                assert by_number[f"RCT-{year}-0001"]["payment_kind"] == "sale"
                assert by_number[f"RCT-{year}-0003"]["payment_kind"] == "installment"
                assert by_number[f"RCT-{year}-0004"]["payment_kind"] == "final"
                assert by_number[f"RCT-{year}-0002"]["payment_kind"] == "final"
                assert by_number[f"INV-{year}-0002"]["items"] == "Bag of rice ×1, Cooking oil 1 gal ×2 + 1 more"
                assert by_number[f"INV-{year}-0002"]["customer_phone"] == "+231 88 555 0101"
                assert (await c.get("/api/v1/documents?kind=invoice", headers=H)).json()["total"] == 2
                assert (await c.get("/api/v1/documents?status=open", headers=H)).json()["total"] == 0
                assert (await c.get("/api/v1/documents?q=jean", headers=H)).json()["total"] == 5

                # An overdue invoice: due yesterday (backdated sale), nothing paid.
                s4 = await sale([(shirt, 2)], 0, customer_id=jean, sale_date=(today - timedelta(days=3)).isoformat(),
                                due_date=(today - timedelta(days=1)).isoformat())
                listed = (await c.get("/api/v1/documents?status=overdue", headers=H)).json()
                assert listed["total"] == 1 and listed["rows"][0]["sale_id"] == s4["id"]
                summary = (await c.get("/api/v1/documents/summary", headers=H)).json()
                assert summary["owed_cents"] == 5000 and summary["overdue_cents"] == 5000 and summary["overdue_invoices"] == 1
                r = await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": shirt, "quantity": 1}], "payments": [],
                                 "customer_id": jean, "due_date": (today - timedelta(days=1)).isoformat()})
                assert r.status_code == 422  # due before the sale date
                r = await c.patch(f"/api/v1/documents/sale/{s4['id']}/due-date", headers=H, json={"due_date": (today + timedelta(days=5)).isoformat()})
                assert r.status_code == 200 and r.json()["status"] == "unpaid"

                # A paid walk-in sale can still get an invoice, marked PAID.
                inv1 = await c.post(f"/api/v1/documents/sale/{s1['id']}/invoice", headers=H)
                assert inv1.status_code == 200 and inv1.json()["number"] == f"INV-{year}-0004" and inv1.json()["status"] == "paid"
                again = await c.post(f"/api/v1/documents/sale/{s1['id']}/invoice", headers=H)
                assert again.json()["number"] == f"INV-{year}-0004"  # asking twice gives the same invoice
                assert (await c.get(f"/api/v1/documents/sale/{s1['id']}?as=receipt", headers=H)).json()["number"] == f"RCT-{year}-0001"

                # Settings printed on invoices, and the default terms for new invoices.
                r = await c.put("/api/v1/documents/settings", headers=H, json={"invoice_due_days": 30, "document_note": "Pay by Orange Money: 0777 123 456"})
                assert r.status_code == 200
                s5 = await sale([(shirt, 1)], 1000, customer_id=jean)
                assert s5["due_date"] == (today + timedelta(days=30)).isoformat()
                assert (await c.get(f"/api/v1/documents/sale/{s5['id']}", headers=H)).json()["note"] == "Pay by Orange Money: 0777 123 456"

                # Another business can't open these.
                other = (await c.get(f"/api/v1/documents/sale/{s1['id']}", headers={"X-Organization-Id": str(uuid.uuid4())})).status_code
                assert other in (403, 404)
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
