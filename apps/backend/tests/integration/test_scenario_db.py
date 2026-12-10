"""The upgrade document's scenario: 11 kinds of transaction, then every module and statement must agree.

 1 opening cash 100,000 put in by the owner      7 unpaid supplier bill: 10 units @ 1,000
 2 stock bought for cash: 10 units @ 1,000        8 part supplier payment: 4,000
 3 cash sale: 3 @ 2,000                           9 return of 1 unit from the cash sale, refunded in cash
 4 credit sale to Jean: 4 @ 2,000                10 bank: 20,000 moved from cash to the bank
 5 Jean pays 3,000                               11 stock adjustment: 1 unit damaged
 6 rent 5,000 paid in cash
"""
import asyncio
import os
import uuid
from datetime import datetime, timezone

import pytest

pytestmark = pytest.mark.skipif(os.environ.get("INTEGRATION_DATABASE") != "1", reason="set INTEGRATION_DATABASE=1")


def test_scenario_everything_agrees():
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
            u = User(id=uuid.uuid4(), full_name="Scenario owner", email=f"s{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Scenario Shop", currency="rwf", currency_exponent=0, timezone="UTC",
                             subscription_status="active", plan="full", country="RW")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        today = datetime.now(timezone.utc).date()
        C = lambda rwf: rwf * 100  # cents

        async def ok(r, code=201):
            assert r.status_code in (code, 200), r.text
            return r.json()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                p = await ok(await c.post("/api/v1/products", headers=K(), json={"name": "Rice 5kg", "selling_price_cents": C(2000),
                                                                             "cost_price_cents": C(1000), "initial_stock": 0}))
                sup = (await ok(await c.post("/api/v1/suppliers", headers=K(), json={"name": "Azam"})))["id"]
                jean = (await ok(await c.post("/api/v1/customers", headers=K(), json={"name": "Jean"})))["id"]
                accts = (await c.get("/api/v1/expense-accounts", headers=H)).json()
                rent_acct = next(a for a in accts if a.get("account_code") == "6000")
                rent = await ok(await c.post("/api/v1/expense-categories", headers=H, json={"name": "Rent", "account_id": rent_acct["id"]}))

                # 1 Opening cash: the owner puts in 100,000.
                await ok(await c.post("/api/v1/money", headers=K(), json={"kind": "owner_in", "amount_cents": C(100000), "method": "cash"}))
                # 2 Stock bought for cash.
                await ok(await c.post("/api/v1/purchases", headers=K(), json={"supplier_id": sup, "items": [
                    {"product_id": p["id"], "quantity": 10, "unit_cost_cents": C(1000)}], "amount_paid_cents": C(10000), "payment_method": "cash"}))
                # 3 Cash sale.
                cash_sale = await ok(await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": p["id"], "quantity": 3}],
                                                                               "payments": [{"method": "cash", "amount_cents": C(6000)}]}))
                # 4 Credit sale to Jean.
                credit_sale = await ok(await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": p["id"], "quantity": 4}],
                                                                                 "payments": [], "customer_id": jean}))
                # 5 Jean pays part.
                await ok(await c.post("/api/v1/payments/customer", headers=K(), json={"customer_id": jean, "amount_cents": C(3000),
                                                                                  "method": "cash", "sale_id": credit_sale["id"]}))
                # 6 Rent paid in cash.
                exp = await ok(await c.post("/api/v1/expenses", headers=K(), json={"category_id": rent["id"], "amount_cents": C(5000),
                               "amount_paid_cents": C(5000), "payment_method": "cash", "incurred_at": today.isoformat(), "description": "Rent"}))
                assert exp["reference"].startswith("EXP-") and exp["payment_status"] == "paid"
                # 7 Unpaid supplier bill (stock on credit).
                bill = await ok(await c.post("/api/v1/purchases", headers=K(), json={"supplier_id": sup, "items": [
                    {"product_id": p["id"], "quantity": 10, "unit_cost_cents": C(1000)}], "amount_paid_cents": 0}))
                # 8 Part payment to the supplier.
                await ok(await c.post("/api/v1/payments/supplier", headers=K(), json={"supplier_id": sup, "amount_cents": C(4000),
                                                                                  "method": "cash", "purchase_id": bill["id"]}))
                # 9 Return of 1 unit from the cash sale, money back in cash, back on the shelf.
                ret = await ok(await c.post(f"/api/v1/sales/{cash_sale['id']}/return", headers=K(), json={
                    "items": [{"product_id": p["id"], "quantity": 1}], "refund": "cash", "restock": True}))
                assert ret["total_cents"] == C(2000)
                over = await c.post(f"/api/v1/sales/{cash_sale['id']}/return", headers=K(), json={
                    "items": [{"product_id": p["id"], "quantity": 3}], "refund": "cash"})
                assert over.status_code == 422 and "up to 2" in over.text
                # 10 Move 20,000 from cash to the bank.
                await ok(await c.post("/api/v1/money", headers=K(), json={"kind": "transfer", "amount_cents": C(20000),
                                                                      "from_method": "cash", "to_method": "bank"}))
                # 11 One unit damaged.
                await ok(await c.post("/api/v1/inventory/adjustments", headers=K(), json={"product_id": p["id"], "quantity_change": -1,
                                                                                      "reason": "damaged"}))

                q = f"from={today}&to={today}"
                doc = {k: (await c.get(f"/api/v1/reports/doc/{k}?{q}", headers=H)).json() for k in ("income", "balance", "cash", "sales", "expenses")}
                val = lambda d, label: next(r["amount"] for s in d["sections"] for r in s.get("rows", []) if r["label"] == label)
                code = lambda d, cd: next(r["amount"] for s in d["sections"] for r in s.get("rows", []) if r["code"] == cd)

                inc = doc["income"]
                assert val(inc, "Sales") == 14000                       # 6,000 + 8,000: no revenue from Jean's payment
                assert val(inc, "Less: sales returns and refunds") == -2000
                assert val(inc, "Net revenue") == 12000
                assert val(inc, "Cost of goods sold") == 7000          # 7 sold - 1 returned + 1 damaged, at 1,000
                assert val(inc, "Gross profit") == 5000
                assert val(inc, "Total operating expenses") == 5000    # rent only: the supplier payment is not an expense
                assert val(inc, "Net profit for the period") == 0

                bs = doc["balance"]
                assert bs["check"]["balanced"] is True
                assert code(bs, "1000") == 68000 and code(bs, "1010") == 20000   # cash and bank after the move
                assert code(bs, "1100") == 5000                                   # Jean still owes 5,000
                assert code(bs, "1200") == 13000                                  # 13 units on the shelf at 1,000
                assert code(bs, "2000") == 6000                                   # still owed to Azam
                assert val(bs, "Total assets") == 106000 and val(bs, "Total liabilities and equity") == 106000

                cf = doc["cash"]
                assert cf["check"]["balanced"] is True
                assert val(cf, "Cash and bank at the end") == 88000
                assert val(cf, "Net cash from operating activities") == -12000
                assert val(cf, "Net cash from financing activities") == 100000
                assert not any(r["label"] == "Money moved" for s in cf["sections"] for r in s.get("rows", []))  # a transfer is not a cash flow

                assert val(doc["sales"], "Net sales") == 12000
                assert val(doc["expenses"], "Total expenses recognised") == 5000

                # Registers agree with the balance sheet.
                ar = (await c.get("/api/v1/owed/receivables", headers=H)).json()
                ap = (await c.get("/api/v1/owed/payables", headers=H)).json()
                assert ar["summary"]["total_cents"] == C(5000) and ar["parties"][0]["name"] == "Jean"
                assert ap["summary"]["total_cents"] == C(6000) and ap["documents"][0]["due_date"]
                st = (await c.get(f"/api/v1/owed/receivables/statement/{jean}?{q}", headers=H)).json()
                assert [(l["increase"], l["decrease"]) for l in st["lines"]] == [(8000, 0), (0, 3000)] and st["closing"] == 5000
                sst = (await c.get(f"/api/v1/owed/payables/statement/{sup}?{q}", headers=H)).json()
                assert sst["closing"] == 6000

                # Stock on the shelf agrees with the books.
                items = (await c.get(f"/api/v1/stock/items?product_id={p['id']}", headers=H)).json()["items"]
                assert items[0]["on_hand"] == 13 and items[0]["value_cents"] == C(13000)

                # Can't take out more cash than there is; can't repay a loan that doesn't exist.
                assert (await c.post("/api/v1/money", headers=K(), json={"kind": "owner_out", "amount_cents": C(999999),
                                                                         "method": "cash"})).status_code == 422
                assert (await c.post("/api/v1/money", headers=K(), json={"kind": "loan_out", "amount_cents": C(10),
                                                                         "method": "cash"})).status_code == 422
                # A retried request does not record twice.
                key = K()
                for _ in range(2):
                    await ok(await c.post("/api/v1/money", headers=key, json={"kind": "loan_in", "amount_cents": C(1000), "method": "bank", "party": "SACCO"}))
                assert (await c.get("/api/v1/money", headers=H)).json()["loans_owed"] == 1000
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
