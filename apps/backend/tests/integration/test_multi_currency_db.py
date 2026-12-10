"""A Monrovia shop: books in US dollars, also trading in Liberian dollars.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import os
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from zoneinfo import ZoneInfo
from datetime import datetime as _dt


def _today():
    # The shop's own day (Monrovia), not the test machine's.
    return _dt.now(ZoneInfo("Africa/Monrovia")).date()


pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)

RATE = Decimal(1) / Decimal(190)   # 1 LRD = 1/190 USD  (the owner types "1 USD = 190 LRD")


def test_usd_shop_trading_in_lrd():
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
            u = User(id=uuid.uuid4(), full_name="Owner", email=f"lr{uuid.uuid4().hex[:8]}@example.com",
                     phone_number=f"+2317{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(plan="full", name="Monrovia Mart", currency="usd", currency_exponent=2, timezone="Africa/Monrovia",
                             subscription_status="trialing", country="LR")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                # 1. Add LRD at the shop's rate
                r = await c.post("/api/v1/currencies", json={"currency": "lrd", "rate": str(RATE)}, headers=H)
                assert r.status_code == 201, r.text
                assert (await c.post("/api/v1/currencies", json={"currency": "USD", "rate": "1"}, headers=H)).status_code == 422
                # A sale in a currency the shop doesn't use is refused
                # 2. Products: rice priced in USD, water priced in LRD
                rice = (await c.post("/api/v1/products", json={"name": "Rice 25kg", "selling_price_cents": 2500, "cost_price_cents": 2000,
                                                             "initial_stock": 20}, headers=K())).json()
                water = (await c.post("/api/v1/products", json={"name": "Water sachet bag", "selling_price_cents": 10000, "price_currency": "LRD",
                                                              "cost_price_cents": 30, "initial_stock": 100}, headers=K())).json()
                assert water["price_currency"] == "LRD"
                # LRD has decimals in storage? LRD is a 2-decimal currency
                q = (await c.post("/api/v1/sales/quote", json={"items": [{"product_id": rice["id"], "quantity": 1}, {"product_id": water["id"], "quantity": 2}]}, headers=H)).json()
                assert q["currency"] == "USD" and q["total_cents"] == 2500 + 2 * 53  # 100 LRD = 0.5263 -> 0.53 USD each
                q_lrd = (await c.post("/api/v1/sales/quote", json={"currency": "LRD", "items": [{"product_id": water["id"], "quantity": 2}]}, headers=H)).json()
                assert q_lrd["currency"] == "LRD" and q_lrd["total_cents"] == 20000

                # 3. A USD receipt paid partly in dollars, partly in Liberian dollars
                sale = await c.post("/api/v1/sales", json={
                    "items": [{"product_id": rice["id"], "quantity": 1}, {"product_id": water["id"], "quantity": 2}],
                    "payments": [{"method": "cash", "amount_cents": 2000}, {"method": "cash", "amount_cents": 115000, "currency": "LRD"}],
                }, headers=K())
                assert sale.status_code == 201, sale.text
                sale = sale.json()
                assert sale["total_cents"] == 2606 and sale["payment_status"] == "paid"
                assert {(p["currency"], p["amount_foreign_cents"]) for p in sale["payments"]} == {(None, None), ("LRD", 115000)}

                # 4. An LRD receipt paid by mobile money in LRD
                sale2 = (await c.post("/api/v1/sales", json={"currency": "LRD", "items": [{"product_id": water["id"], "quantity": 4}],
                                                            "payments": [{"method": "mobile_money", "amount_cents": 40000, "currency": "LRD"}]}, headers=K())).json()
                assert sale2["currency"] == "LRD" and sale2["total_foreign_cents"] == 40000 and sale2["total_cents"] == 211  # 400/190 = 2.105
                assert sale2["payment_status"] == "paid"

                # 5. An expense paid in LRD cash
                accounts = (await c.get("/api/v1/expense-accounts", headers=H)).json()
                cat = (await c.post("/api/v1/expense-categories", json={"name": "Transport", "account_id": accounts[0]["id"]}, headers=H)).json()
                exp = await c.post("/api/v1/expenses", json={"category_id": cat["id"], "amount_cents": 50000, "amount_paid_cents": 50000,
                                                             "payment_method": "cash", "incurred_at": _today().isoformat(),
                                                             "description": "Taxi to the market", "currency": "LRD"}, headers=K())
                assert exp.status_code == 201, exp.text
                exp = exp.json()
                assert exp["amount_cents"] == 263 and exp["currency"] == "LRD" and exp["amount_foreign_cents"] == 50000

                # 6. Till export with a currency column: LRD and USD receipts, and an LRD refund
                d = (_today() - timedelta(days=1)).strftime("%d/%m/%Y")
                rows = [
                    {"row_number": 2, "date": d, "receipt": "T-1", "product": "Water sachet bag", "quantity": "3", "unit_price": "100", "currency": "L$", "payment_method": "Cash"},
                    {"row_number": 3, "date": d, "receipt": "T-2", "product": "Rice 25kg", "quantity": "1", "unit_price": "25.00", "currency": "USD", "payment_method": "Cash"},
                    {"row_number": 4, "date": d, "receipt": "T-3", "product": "Water sachet bag", "quantity": "-1", "unit_price": "100", "currency": "LRD", "payment_method": "Cash"},
                    {"row_number": 5, "date": d, "receipt": "T-4", "product": "Rice 25kg", "quantity": "1", "unit_price": "25", "currency": "EUR"},
                ]
                res = (await c.post("/api/v1/sales/import", json={"rows": rows}, headers=H)).json()
                assert res["receipts_created"] == 2 and res["refunds_created"] == 1, res
                assert [e["row_number"] for e in res["errors"]] == [5]
                assert res["revenue_cents"] == 158 + 2500 and res["refunded_cents"] == 53  # 300 LRD = 1.58, 100 LRD = 0.53

                # 7. Money by currency on the dashboard
                dash = (await c.get("/api/v1/analytics/dashboard", params={"days": 7}, headers=H)).json()
                money = {m["currency"]: m for m in dash["money_by_currency"]}
                lrd = money["LRD"]
                assert lrd["cash"] == 1150 - 500 + 300 - 100 and lrd["bank"] == 400
                usd = money["USD"]
                assert usd["cash"] == 20 + 25  # only the dollars handed over
                # before revaluing, the books hold LRD at the rates of the day it came in (a cent or two apart)
                assert abs(usd["cash"] + usd["bank"] + lrd["value_in_main"] - dash["kpis"]["cash_balance"]) <= 0.02
                cur = (await c.get("/api/v1/currencies", headers=H)).json()
                assert cur["main"] == "USD" and cur["currencies"][0]["held"]["cash_cents"] == 85000

                # 8. The Liberian dollar weakens: 1 USD = 200 LRD. LRD held is worth less: an exchange loss.
                r = await c.post("/api/v1/currencies/LRD/rate", json={"rate": str(Decimal(1) / Decimal(200))}, headers=H)
                assert r.status_code == 200, r.text
                loss = r.json()["revaluation_main_cents"]
                # held 850 LRD cash + 400 LRD MoMo = 1,250 LRD: worth 6.25 USD now; booked at the old rates
                assert loss < 0
                cur = (await c.get("/api/v1/currencies", headers=H)).json()
                assert cur["currencies"][0]["held"]["value_main_cents"] == 625
                dash = (await c.get("/api/v1/analytics/dashboard", params={"days": 7}, headers=H)).json()
                money = {m["currency"]: m for m in dash["money_by_currency"]}
                assert money["USD"]["cash"] == 45 and money["LRD"]["value_in_main"] == 6.25
                assert round(money["USD"]["cash"] + money["USD"]["bank"] + 6.25, 2) == round(dash["kpis"]["cash_balance"], 2)
                bs = (await c.get("/api/v1/reports/balance-sheet", params={"as_of": _today().isoformat()}, headers=H)).json()
                assert bs["is_balanced"] is True
                inc = (await c.get("/api/v1/reports/income-statement", params={"from": (_today() - timedelta(days=7)).isoformat(), "to": _today().isoformat()}, headers=H)).json()
                assert Decimal(inc["other_income"]) == Decimal(loss) / 100 or Decimal(inc["other_expenses"]) == Decimal(-loss) / 100
                cf = (await c.get("/api/v1/reports/cash-flow", params={"from": (_today() - timedelta(days=7)).isoformat(), "to": _today().isoformat()}, headers=H)).json()
                assert cf["is_reconciled"] is True

                # 9. A currency in use cannot be removed
                assert (await c.delete("/api/v1/currencies/LRD", headers=H)).status_code == 409
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
