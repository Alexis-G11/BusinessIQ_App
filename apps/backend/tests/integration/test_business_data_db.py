"""Export a business's data as CSV files, then delete it after the grace period.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import csv
import io
import os
import time
import uuid
import zipfile
from datetime import date, datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_export_then_delete_business():
    async def run():
        import httpx
        from sqlalchemy import select, text
        from app.auth import AuthPayload, get_auth_payload
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts
        from app.services.business_data import purge_due_businesses

        async def make_business(name):
            async with AsyncSessionLocal() as db:
                owner = await db.scalar(select(Role).where(Role.name == "owner"))
                u = User(id=uuid.uuid4(), full_name="Owner", email=f"del{uuid.uuid4().hex[:8]}@example.com",
                         phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
                o = Organization(plan="full", name=name, currency="rwf", currency_exponent=0, timezone="Africa/Kigali", subscription_status="trialing",
                                 country="RW", phone="+250788000000", tax_identifier="TIN-123")
                db.add_all([u, o]); await db.flush()
                db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
                db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
                await seed_default_chart_of_accounts(db, o.id, commit=False)
                await db.commit()
            return u, o

        user, org = await make_business("Kimironko Mini Market")
        other_user, other = await make_business("Neighbour Shop")
        issued = {"at": int(time.time())}
        who = {"u": user}
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=who["u"].id, email=who["u"].email, aal="aal1", issued_at=issued["at"])
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                for u, o in ((user, org), (other_user, other)):
                    who["u"] = u
                    H = {"X-Organization-Id": str(o.id)}
                    prods = [{"row_number": 2, "name": "Rice 5kg", "selling_price": "9000", "cost_price": "7000", "opening_stock": "50", "sku": "RIC"},
                             {"row_number": 3, "name": "Milk 500ml", "selling_price": "700", "cost_price": "500", "opening_stock": "100", "sku": "MLK"}]
                    assert (await c.post("/api/v1/products/import", json={"rows": prods}, headers={**H, "Idempotency-Key": uuid.uuid4().hex})).status_code == 200
                    d = (date.today() - timedelta(days=1)).strftime("%d/%m/%Y")
                    rows = [{"row_number": 2, "date": d, "receipt": "A", "sku": "RIC", "quantity": "2", "unit_price": "9000"},
                            {"row_number": 3, "date": d, "receipt": "A", "sku": "MLK", "quantity": "1", "unit_price": "700"},
                            {"row_number": 4, "date": d, "receipt": "B", "sku": "MLK", "quantity": "-1", "unit_price": "700"}]
                    assert (await c.post("/api/v1/sales/import", json={"rows": rows}, headers=H)).json()["refunds_created"] == 1

                who["u"] = user
                H = {"X-Organization-Id": str(org.id)}
                # 1. Export
                r = await c.get("/api/v1/business-data/export", headers=H)
                assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
                zf = zipfile.ZipFile(io.BytesIO(r.content))
                names = set(zf.namelist())
                assert {"README.txt", "products.csv", "sales.csv", "sale_items.csv", "journal_lines.csv", "stock_movements.csv"} <= names
                def rows_of(n):
                    return list(csv.DictReader(io.StringIO(zf.read(n).decode("utf-8-sig"))))
                assert {p["name"] for p in rows_of("products.csv")} == {"Rice 5kg", "Milk 500ml"}
                sales = rows_of("sales.csv")
                assert sorted(s["status"] for s in sales) == ["completed", "refunded"]
                lines = rows_of("journal_lines.csv")
                assert sum(float(l["debit"]) for l in lines) == sum(float(l["credit"]) for l in lines) > 0
                assert all(s["organization_id"] == str(org.id) for s in sales)   # nothing from the neighbour

                # 2. Only the owner, only with the exact name, only right after signing in
                assert (await c.post("/api/v1/business-data/deletion", json={"confirm_name": "Kimironko"}, headers=H)).status_code == 422
                issued["at"] = int(time.time()) - 3600
                assert (await c.post("/api/v1/business-data/deletion", json={"confirm_name": "Kimironko Mini Market"}, headers=H)).status_code == 401
                issued["at"] = int(time.time())
                r = await c.post("/api/v1/business-data/deletion", json={"confirm_name": "kimironko  mini market"}, headers=H)
                assert r.status_code == 200 and r.json()["scheduled_for"]
                # cancel and ask again
                assert (await c.delete("/api/v1/business-data/deletion", headers=H)).json()["scheduled_for"] is None
                assert (await c.post("/api/v1/business-data/deletion", json={"confirm_name": "Kimironko Mini Market"}, headers=H)).status_code == 200

                # 3. Not deleted during the grace period
                assert await purge_due_businesses(AsyncSessionLocal) == 0
                assert (await c.get("/api/v1/products", headers=H)).status_code == 200

                # 4. After the grace period
                async with AsyncSessionLocal() as db:
                    await db.execute(text("UPDATE organizations SET deletion_scheduled_for = timezone('utc', now()) - interval '1 minute' WHERE id = :o"), {"o": org.id})
                    await db.commit()
                assert await purge_due_businesses(AsyncSessionLocal) >= 1
                async with AsyncSessionLocal() as db:
                    for table in ("products", "sales", "payments", "journal_entries", "inventory_transactions", "accounts", "customers", "user_roles"):
                        n = await db.scalar(text(f"SELECT count(*) FROM {table} WHERE organization_id = :o"), {"o": org.id})
                        assert n == 0, table
                    gone = await db.get(Organization, org.id)
                    assert gone.name == "Deleted business" and gone.phone is None and gone.tax_identifier is None and gone.deleted_at
                    assert await db.scalar(text("SELECT count(*) FROM organization_users WHERE organization_id = :o AND revoked_at IS NULL"), {"o": org.id}) == 0
                    assert await db.scalar(text("SELECT count(*) FROM organization_audit_events WHERE organization_id = :o"), {"o": org.id}) >= 1
                    # the neighbour is untouched
                    assert await db.scalar(text("SELECT count(*) FROM sales WHERE organization_id = :o"), {"o": other.id}) == 2
                assert (await c.get("/api/v1/products", headers=H)).status_code in (403, 404)
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
