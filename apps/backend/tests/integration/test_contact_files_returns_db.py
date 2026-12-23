"""Receipts and invoices on a contact's page, uploaded supplier papers, and returns from any past day."""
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

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


def test_contact_papers_and_late_returns():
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
            u = User(id=uuid.uuid4(), full_name="Papers owner", email=f"papers{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}",
                     phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            orgs = [Organization(name=n, currency="lrd", currency_exponent=2, timezone="Africa/Monrovia",
                                 subscription_status="active", plan="full", country="LR", phone="+231770000111")
                    for n in ("Monrovia Furniture", "Other Shop")]
            db.add_all([u, *orgs]); await db.flush()
            for o in orgs:
                db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
                db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
                await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(orgs[0].id)}
        OTHER = {"X-Organization-Id": str(orgs[1].id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}  # noqa: E731

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                john = (await c.post("/api/v1/customers", headers=K(), json={"name": "John Kollie", "phone": "+231770123456"})).json()
                metro = (await c.post("/api/v1/suppliers", headers=K(), json={"name": "Metro Timber"})).json()
                sofa = (await c.post("/api/v1/products", headers=K(), json={"name": "Sofa set 3-seater", "selling_price_cents": 4500000,
                                                                            "cost_price_cents": 3000000, "initial_stock": 5})).json()

                # A sale to John 10 days ago.
                day = datetime.now(ZoneInfo("Africa/Monrovia")).date() - timedelta(days=10)
                r = await c.post("/api/v1/sales", headers=K(), json={
                    "customer_id": john["id"], "items": [{"product_id": sofa["id"], "quantity": 2}],
                    "payments": [{"method": "cash", "amount_cents": 9000000}], "sale_date": day.isoformat()})
                assert r.status_code == 201, r.text
                sale = r.json()

                # John's page lists his receipt.
                docs = (await c.get(f"/api/v1/documents?customer_id={john['id']}", headers=H)).json()
                assert [d["sale_id"] for d in docs["rows"]] == [sale["id"]] and docs["rows"][0]["kind"] == "receipt"

                # The Returns tab finds the old sale by product, receipt number or phone.
                for q in ("sofa", sale["receipt_number"], "770123456"):
                    found = (await c.get(f"/api/v1/sales?status=completed&q={q}", headers=H)).json()
                    assert [s["id"] for s in found] == [sale["id"]], q
                    assert found[0]["receipt_number"] == sale["receipt_number"]

                # Ten days later, one sofa comes back: allowed, stock goes back, listed under returns.
                r = await c.post(f"/api/v1/sales/{sale['id']}/return", headers=K(), json={
                    "items": [{"product_id": sofa["id"], "quantity": 1}], "refund": "cash", "restock": True})
                assert r.status_code == 201, r.text
                back = (await c.get("/api/v1/sales?status=refunded", headers=H)).json()
                assert len(back) == 1 and back[0]["total_cents"] == 4500000 and sale["receipt_number"] in back[0]["notes"]
                stock = (await c.get(f"/api/v1/products/{sofa['id']}", headers=H)).json()
                assert int(float(stock["stock_quantity"])) == 4

                # Supplier papers: upload the PDF invoice, list it, open it, refuse a wrong type, keep it private.
                r = await c.post(f"/api/v1/suppliers/{metro['id']}/files", headers=H,
                                 files={"file": ("invoice-4471.pdf", PDF, "application/pdf")},
                                 data={"title": "Invoice 4471, timber", "doc_date": day.isoformat()})
                assert r.status_code == 201, r.text
                fid = r.json()["id"]
                files = (await c.get(f"/api/v1/suppliers/{metro['id']}/files", headers=H)).json()["files"]
                assert [(f["title"], f["doc_date"]) for f in files] == [("Invoice 4471, timber", day.isoformat())]
                got = await c.get(f"/api/v1/suppliers/files/{fid}", headers=H)
                assert got.status_code == 200 and got.content == PDF and got.headers["content-type"] == "application/pdf"
                bad = await c.post(f"/api/v1/suppliers/{metro['id']}/files", headers=H,
                                   files={"file": ("notes.txt", b"hello", "text/plain")})
                assert bad.status_code == 422 and "photo" in bad.json()["detail"]
                assert (await c.get(f"/api/v1/suppliers/files/{fid}", headers=OTHER)).status_code == 404
                assert (await c.get(f"/api/v1/suppliers/{metro['id']}/files", headers=OTHER)).status_code == 404
                # A supplier file is not reachable as a customer file.
                assert (await c.get(f"/api/v1/customers/files/{fid}", headers=H)).status_code == 404

                # Customers can keep papers too; deleting removes it.
                r = await c.post(f"/api/v1/customers/{john['id']}/files", headers=H,
                                 files={"file": ("order.jpg", b"\xff\xd8\xff\xe0fakejpeg", "image/jpeg")})
                assert r.status_code == 201, r.text
                assert (await c.delete(f"/api/v1/customers/files/{r.json()['id']}", headers=H)).json() == {"deleted": True}
                assert (await c.get(f"/api/v1/customers/{john['id']}/files", headers=H)).json()["files"] == []
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
