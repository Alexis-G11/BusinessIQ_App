"""Business separation: business B must never read, change or use business A's records.

Two real businesses on a real database. A creates one of everything; B's owner then
tries every route that takes an ID, and every form that names another record, with
A's IDs. Each attempt must fail (403/404/409/422) and A's data must be unchanged.
"""
import asyncio
import os
import uuid
from datetime import datetime, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)

REFUSED = {400, 403, 404, 409, 422}


def test_one_business_cannot_touch_another():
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

        async def make_business(name):
            async with AsyncSessionLocal() as db:
                owner = await db.scalar(select(Role).where(Role.name == "owner"))
                u = User(id=uuid.uuid4(), full_name=f"{name} owner", email=f"t{uuid.uuid4().hex[:10]}@example.com",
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

        ua, oa = await make_business("Shop A")
        ub, ob = await make_business("Shop B")
        who = {"user": ua}
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=who["user"].id, email=who["user"].email, aal="aal1")
        HA = {"X-Organization-Id": str(oa.id)}
        HB = {"X-Organization-Id": str(ob.id)}
        KA = lambda: {**HA, "Idempotency-Key": uuid.uuid4().hex}
        KB = lambda: {**HB, "Idempotency-Key": uuid.uuid4().hex}
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                async def ok(r, code=(200, 201)):
                    assert r.status_code in code, f"{r.request.method} {r.request.url}: {r.status_code} {r.text}"
                    return r.json()

                # --- Shop A creates one of everything ---
                who["user"] = ua
                prod = await ok(await c.post("/api/v1/products", json={"name": "A Rice", "selling_price_cents": 150000, "cost_price_cents": 100000, "initial_stock": 50}, headers=KA()))
                cat = await ok(await c.post("/api/v1/categories", json={"name": "A Grains"}, headers=KA()))
                cust = await ok(await c.post("/api/v1/customers", json={"name": "A Customer"}, headers=KA()))
                supp = await ok(await c.post("/api/v1/suppliers", json={"name": "A Supplier"}, headers=KA()))
                sale = await ok(await c.post("/api/v1/sales", json={"customer_id": cust["id"], "items": [{"product_id": prod["id"], "quantity": 2}],
                                                                    "payments": [{"method": "cash", "amount_cents": 100000}]}, headers=KA()))
                pay = await ok(await c.post("/api/v1/payments/customer", json={"customer_id": cust["id"], "amount_cents": 50000, "method": "cash", "sale_id": sale["id"]}, headers=KA()))
                purch = await ok(await c.post("/api/v1/purchases", json={"supplier_id": supp["id"], "items": [{"product_id": prod["id"], "quantity": 5, "unit_cost_cents": 100000}],
                                                                         "amount_paid_cents": 0}, headers=KA()))
                eaccts = await ok(await c.get("/api/v1/expense-accounts", headers=HA))
                await ok(await c.post("/api/v1/expense-categories", json={"name": "A Rent", "account_id": eaccts[0]["id"]}, headers=KA()))
                ecats = await ok(await c.get("/api/v1/expense-categories", headers=HA))
                exp = await ok(await c.post("/api/v1/expenses", json={"category_id": ecats[0]["id"], "amount_cents": 20000, "amount_paid_cents": 0,
                                                                      "incurred_at": "2026-11-01",
                                                                      "description": "A rent", "supplier_id": supp["id"]}, headers=KA()))
                totals = await ok(await c.post("/api/v1/bookkeeping/daily-totals", json={"day": "2026-11-01", "amounts": [{"method": "cash", "amount_cents": 300000}]}, headers=KA()))
                members = await ok(await c.get("/api/v1/memberships/members", headers=HA))
                member_a = members[0]["id"] if isinstance(members, list) else members["members"][0]["id"]
                stock_before = (await ok(await c.get(f"/api/v1/products/{prod['id']}", headers=HA)))["stock_quantity"]

                # --- Shop B's owner tries Shop A's IDs ---
                who["user"] = ub
                bprod = await ok(await c.post("/api/v1/products", json={"name": "B Soap", "selling_price_cents": 500, "cost_price_cents": 300, "initial_stock": 5}, headers=KB()))
                attempts = [
                    ("GET", f"/api/v1/products/{prod['id']}", None),
                    ("PATCH", f"/api/v1/products/{prod['id']}", {"selling_price_cents": 1}),
                    ("DELETE", f"/api/v1/products/{prod['id']}", None),
                    ("PATCH", f"/api/v1/categories/{cat['id']}", {"name": "stolen"}),
                    ("DELETE", f"/api/v1/categories/{cat['id']}", None),
                    ("GET", f"/api/v1/customers/{cust['id']}", None),
                    ("PATCH", f"/api/v1/customers/{cust['id']}", {"name": "stolen"}),
                    ("GET", f"/api/v1/suppliers/{supp['id']}", None),
                    ("PATCH", f"/api/v1/suppliers/{supp['id']}", {"name": "stolen"}),
                    ("GET", f"/api/v1/sales/{sale['id']}", None),
                    ("GET", f"/api/v1/payments/{pay['id']}", None),
                    ("GET", f"/api/v1/receivables/{cust['id']}", None),
                    ("GET", f"/api/v1/purchases/{purch['id']}", None),
                    ("GET", f"/api/v1/payables/{supp['id']}", None),
                    ("DELETE", f"/api/v1/bookkeeping/daily-totals/{totals['id']}", None),
                    ("PATCH", f"/api/v1/memberships/members/{member_a}", {"role": "manager"}),
                    ("DELETE", f"/api/v1/memberships/members/{member_a}", None),
                    # Forms in B that name A's records
                    ("POST", "/api/v1/sales", {"items": [{"product_id": prod["id"], "quantity": 1}], "payments": [{"method": "cash", "amount_cents": 150000}]}),
                    ("POST", "/api/v1/sales", {"customer_id": cust["id"], "items": [{"product_id": bprod["id"], "quantity": 1}], "payments": []}),
                    ("POST", "/api/v1/sales/quote", {"items": [{"product_id": prod["id"], "quantity": 1}]}),
                    ("POST", "/api/v1/payments/customer", {"customer_id": cust["id"], "amount_cents": 100, "method": "cash"}),
                    ("POST", "/api/v1/payments/supplier", {"supplier_id": supp["id"], "amount_cents": 100, "method": "cash"}),
                    ("POST", "/api/v1/purchases", {"items": [{"product_id": prod["id"], "quantity": 1, "unit_cost_cents": 100}], "amount_paid_cents": 100, "payment_method": "cash"}),
                    ("POST", "/api/v1/purchases", {"supplier_id": supp["id"], "items": [{"product_id": bprod["id"], "quantity": 1, "unit_cost_cents": 100}], "amount_paid_cents": 0}),
                    ("POST", "/api/v1/inventory/adjustments", {"product_id": prod["id"], "counted_quantity": 0, "reason": "count_correction"}),
                    ("POST", "/api/v1/expenses", {"category_id": ecats[0]["id"], "amount_cents": 100, "incurred_at": "2026-11-01", "description": "x"}),
                    ("POST", "/api/v1/expense-categories", {"name": "x", "account_id": eaccts[0]["id"]}),
                ]
                leaks = []
                for method, url, body in attempts:
                    h = KB() if method != "GET" else HB
                    r = await c.request(method, url, json=body, headers=h)
                    if r.status_code not in REFUSED:
                        leaks.append(f"{method} {url} body={body} -> {r.status_code} {r.text[:200]}")
                    elif r.status_code == 422 and '"loc"' in r.text:
                        leaks.append(f"{method} {url}: refused only because the test form was invalid, so separation was not tested: {r.text[:160]}")
                # A's header with B's user: B is not a member of A.
                for url in [f"/api/v1/products/{prod['id']}", "/api/v1/sales", "/api/v1/analytics/dashboard"]:
                    r = await c.get(url, headers=HA)
                    if r.status_code not in REFUSED:
                        leaks.append(f"GET {url} with Shop A's header as Shop B's owner -> {r.status_code}")
                # Lists in B never show A's records.
                for url, key in [("/api/v1/products", "A Rice"), ("/api/v1/customers", "A Customer"), ("/api/v1/suppliers", "A Supplier")]:
                    r = await c.get(url, headers=HB)
                    if key in r.text:
                        leaks.append(f"{url} in Shop B lists Shop A's {key}")
                assert not leaks, "Business separation failures:\n" + "\n".join(leaks)

                # --- A's data is untouched ---
                who["user"] = ua
                p = await ok(await c.get(f"/api/v1/products/{prod['id']}", headers=HA))
                assert p["selling_price_cents"] == 150000 and p["stock_quantity"] == stock_before and p["is_active"]
                assert (await ok(await c.get(f"/api/v1/customers/{cust['id']}", headers=HA)))["name"] == "A Customer"
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
