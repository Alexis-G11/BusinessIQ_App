"""POS sales upload against a real database: books, stock, duplicates.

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


def test_pos_upload_records_books_stock_and_never_duplicates():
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
            u = User(id=uuid.uuid4(), full_name="POS Owner", email=f"pos{uuid.uuid4().hex[:8]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(plan="full", name="POS Mart", currency="rwf", currency_exponent=0, timezone="Africa/Kigali", subscription_status="trialing", country="RW")
            db.add_all([u, o])
            await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                products = [
                    {"row_number": 2, "name": "Rice 5kg", "selling_price": "9000", "cost_price": "7000", "opening_stock": "50", "barcode": "2100000000012", "sku": "RIC-5"},
                    {"row_number": 3, "name": "Milk 500ml", "selling_price": "700", "cost_price": "500", "opening_stock": "100", "sku": "MLK-1"},
                    {"row_number": 4, "name": "Tomatoes (kg)", "selling_price": "1200", "cost_price": "800", "opening_stock": "30"},
                ]
                r = await c.post("/api/v1/products/import", json={"rows": products}, headers={**H, "Idempotency-Key": uuid.uuid4().hex})
                assert r.status_code == 200 and r.json()["created"] == 3, r.text
                d = (date.today() - timedelta(days=1)).strftime("%d/%m/%Y")
                rows = [
                    # receipt A: barcode + unit price, two lines, MoMo
                    {"row_number": 2, "date": d, "receipt": "A-1", "barcode": "2100000000012", "quantity": "2", "unit_price": "9,000", "payment_method": "MoMo"},
                    {"row_number": 3, "date": d, "receipt": "A-1", "sku": "mlk-1", "quantity": "3", "unit_price": "700", "payment_method": "MoMo"},
                    # receipt B: name + line total only, with a discount, cash; weighed tomatoes
                    {"row_number": 4, "date": d, "receipt": "B-7", "product": "milk 500ml", "quantity": "3", "line_total": "2,000"},
                    {"row_number": 5, "date": d, "receipt": "B-7", "product": "Tomatoes (kg)", "quantity": "0.75", "unit_price": "1200"},
                    # receipt C: contains an unknown product -> whole receipt skipped
                    {"row_number": 6, "date": d, "receipt": "C-9", "sku": "MLK-1", "quantity": "1", "unit_price": "700"},
                    {"row_number": 7, "date": d, "receipt": "C-9", "product": "Unknown biscuits", "quantity": "1", "unit_price": "500"},
                ]
                r = await c.post("/api/v1/sales/import", json={"rows": rows}, headers=H)
                assert r.status_code == 200, r.text
                res = r.json()
                assert res["receipts_created"] == 2 and res["lines_imported"] == 4
                expected = 2 * 9000 + 3 * 700 + 2000 + 900   # 0.75 kg × 1,200 = 900 (whole francs)
                assert res["revenue_cents"] == expected * 100
                assert {e["row_number"] for e in res["errors"]} == {6, 7}
                assert any("weight" in w["message"] for w in res["warnings"])

                # same file again: nothing new
                again = (await c.post("/api/v1/sales/import", json={"rows": rows}, headers=H)).json()
                assert again["receipts_created"] == 0 and again["receipts_already_imported"] == 2

                # stock and books
                plist = {p["name"]: p for p in (await c.get("/api/v1/products", params={"limit": 10}, headers=H)).json()}
                assert plist["Rice 5kg"]["stock_quantity"] == 48
                assert plist["Milk 500ml"]["stock_quantity"] == 94
                assert plist["Tomatoes (kg)"]["stock_quantity"] == 29
                dash = (await c.get("/api/v1/analytics/dashboard", params={"days": 7}, headers=H)).json()
                assert round(dash["kpis"]["revenue"]) == expected
                assert dash["kpis"]["cost_of_goods_sold"] == 2 * 7000 + 6 * 500 + 800
                assert round(sum(x["revenue"] for x in dash["category_breakdown"])) == expected
                methods = {m["method"]: m["amount"] for m in dash["payment_methods"]}
                assert methods == {"mobile_money": 20100.0, "cash": 2900.0}
                bs = (await c.get("/api/v1/reports/balance-sheet", params={"as_of": date.today().isoformat()}, headers=H)).json()
                assert bs["is_balanced"] is True

                # Refunds: a returned rice bag (negative quantity), and an exchange receipt
                # where milk is returned (negative total) and tomatoes bought instead.
                refunds = [
                    {"row_number": 2, "date": d, "receipt": "RT-1", "barcode": "2100000000012", "quantity": "-1", "unit_price": "9000", "payment_method": "MoMo"},
                    {"row_number": 3, "date": d, "receipt": "EX-2", "sku": "MLK-1", "quantity": "2", "line_total": "-1,400", "payment_method": "Cash", "type": "Return"},
                    {"row_number": 4, "date": d, "receipt": "EX-2", "product": "Tomatoes (kg)", "quantity": "1", "unit_price": "1200", "payment_method": "Cash"},
                ]
                res = (await c.post("/api/v1/sales/import", json={"rows": refunds}, headers=H)).json()
                assert res["refunds_created"] == 2 and res["receipts_created"] == 1, res
                assert res["refunded_cents"] == (9000 + 1400) * 100 and res["revenue_cents"] == 1200 * 100
                again = (await c.post("/api/v1/sales/import", json={"rows": refunds}, headers=H)).json()
                assert again["refunds_created"] == 0 and again["receipts_created"] == 0 and again["receipts_already_imported"] == 3

                plist = {p["name"]: p for p in (await c.get("/api/v1/products", params={"limit": 10}, headers=H)).json()}
                assert plist["Rice 5kg"]["stock_quantity"] == 49      # one bag back on the shelf
                assert plist["Milk 500ml"]["stock_quantity"] == 96
                assert plist["Tomatoes (kg)"]["stock_quantity"] == 28
                net = expected - 9000 - 1400 + 1200
                dash = (await c.get("/api/v1/analytics/dashboard", params={"days": 7}, headers=H)).json()
                assert round(dash["kpis"]["revenue"]) == net
                assert dash["kpis"]["cost_of_goods_sold"] == 2 * 7000 + 6 * 500 + 800 - 7000 - 2 * 500 + 800
                assert round(sum(x["revenue"] for x in dash["category_breakdown"])) == net
                assert dash["kpis"]["sales_count"] == 3
                inc = (await c.get("/api/v1/reports/income-statement", params={"from": d[6:] + "-01-01", "to": date.today().isoformat()}, headers=H)).json()
                assert round(float(inc["revenue"])) == net
                cf = (await c.get("/api/v1/reports/cash-flow", params={"from": (date.today() - timedelta(days=7)).isoformat(), "to": date.today().isoformat()}, headers=H)).json()
                assert cf["is_reconciled"] is True
                bs = (await c.get("/api/v1/reports/balance-sheet", params={"as_of": date.today().isoformat()}, headers=H)).json()
                assert bs["is_balanced"] is True
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
