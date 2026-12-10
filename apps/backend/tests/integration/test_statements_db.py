"""The five statements on a real database agree with each other and with the books."""
import asyncio
import io
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(os.environ.get("INTEGRATION_DATABASE") != "1", reason="set INTEGRATION_DATABASE=1")


def test_statements_agree():
    async def run():
        import httpx
        import openpyxl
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
            u = User(id=uuid.uuid4(), full_name="Report owner", email=f"r{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Report Shop", currency="rwf", currency_exponent=0, timezone="UTC",
                             subscription_status="active", plan="full", country="RW", address={"formatted": "KN 5 Rd, Kigali"})
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}
        today = datetime.now(timezone.utc).date()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                p = (await c.post("/api/v1/products", headers=K(), json={"name": "Sugar 1kg", "selling_price_cents": 150000,
                                                                     "cost_price_cents": 100000, "initial_stock": 50})).json()
                cust = (await c.post("/api/v1/customers", headers=K(), json={"name": "Jean"})).json()["id"]
                r = await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": p["id"], "quantity": 4}],
                                 "payments": [{"method": "cash", "amount_cents": 600000}]})
                assert r.status_code == 201, r.text
                r = await c.post("/api/v1/sales", headers=K(), json={"items": [{"product_id": p["id"], "quantity": 2}],
                                 "payments": [{"method": "mobile_money", "amount_cents": 100000}], "customer_id": cust})
                assert r.status_code == 201, r.text
                q = f"from={today - timedelta(days=today.day - 1)}&to={today}"
                docs = {k: (await c.get(f"/api/v1/reports/doc/{k}?{q}", headers=H)).json()
                        for k in ("income", "balance", "cash", "sales", "expenses")}
                inc, bs, cf, sales = docs["income"], docs["balance"], docs["cash"], docs["sales"]
                assert bs["check"]["balanced"] is True and cf["check"]["balanced"] is True
                net_rev = next(r for s in inc["sections"] for r in s["rows"] if r["label"] == "Net revenue")["amount"]
                net_sales = next(r for r in sales["sections"][0]["rows"] if r["label"] == "Net sales")["amount"]
                assert net_rev == net_sales == 9000  # 4 x 1,500 + 2 x 1,500
                gp = next(r for s in inc["sections"] for r in s["rows"] if r["label"] == "Gross profit")["amount"]
                assert gp == 3000
                ar = next(r for s in bs["sections"] for r in s["rows"] if r["code"] == "1100")["amount"]
                assert ar == 2000  # Jean still owes 2,000
                paid = {r["label"]: r["amount"] for r in sales["sections"][1]["rows"] if r["amount"] is not None}
                assert paid["Cash"] == 6000 and paid["Mobile money"] == 1000 and paid["On credit (not paid when sold)"] == 2000
                closing = next(r for s in cf["sections"] for r in s["rows"] if r["label"] == "Cash and bank at the end")["amount"]
                assert closing == 7000  # only money actually received
                # Opening stock put in by the owner is not cash: it is listed separately.
                assert cf["sections"][-1]["title"].startswith("Non-cash")
                assert bs["business"]["lines"][0] == "KN 5 Rd, Kigali" and inc["provisional"] is True

                acts = (await c.get(f"/api/v1/reports/activity?code=4000&{q}", headers=H)).json()
                assert acts["total"] == 2 and acts["lines"][0]["source_type"] == "sale"
                cmp = (await c.get(f"/api/v1/reports/doc/income?{q}&cmp_from={today - timedelta(days=400)}&cmp_to={today - timedelta(days=370)}", headers=H)).json()
                assert cmp["compare"] and next(r for s in cmp["sections"] for r in s["rows"] if r["label"] == "Net revenue")["prev"] == 0
                x = await c.get(f"/api/v1/reports/xlsx/all?{q}", headers=H)
                assert x.status_code == 200
                wb = openpyxl.load_workbook(io.BytesIO(x.content))
                assert wb.sheetnames == ["Income statement", "Balance sheet", "Cash flow", "Sales", "Expenses"]
                assert (await c.get(f"/api/v1/reports/doc/income?from={today}&to={today - timedelta(days=1)}", headers=H)).status_code == 422
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
