"""Product upload on a real database: read a file, check, save, and upload it again safely."""
import asyncio
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)

NOTES = """# BUSINESSIQ PRODUCT LIST
# Type your products like the examples below, then save this file and upload it to BusinessIQ.
# Lines starting with # are instructions: you can leave them or delete them.
#
# Only Name and Selling Price are required. Leave out anything you don't know.
# Write prices for ONE unit, as plain numbers (27 or 1.50), with no currency sign.
# Leave one empty line between products.

PRODUCT 1
Name: White Rice 25kg
Category: Groceries
Purchase Price: 20
Selling Price: 27
Unit: Bag
Quantity in Stock: 100

PRODUCT 2
Name: Cooking Oil 5L
Category: Groceries
Purchase Price: 15
Selling Price: 20
Unit: Carton
Quantity in Stock: 50

PRODUCT 3
Name: Sardines in tomato sauce
Category: Canned Food
Purchase Price: 1
Selling Price: 1.50
Unit: Tin
Quantity in Stock: 200
Barcode: 6001234567890

PRODUCT 4
Name: Biscuits
Category: Snacks
Purchase Price: 2
Selling Price: 3
Unit: Pack
Quantity in Stock: 100

PRODUCT 5
Name: 
Category: 
Purchase Price: 
Selling Price: 
Unit: 
Quantity in Stock: 
"""

TEMPLATES = Path(__file__).resolve().parents[3] / "frontend" / "public" / "templates"


def test_upload_preview_save_and_reupload(monkeypatch):
    async def run():
        import httpx
        from sqlalchemy import func, select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.inventory import InventoryTransaction
        from app.models.organization import Organization
        from app.models.product import Product
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services import ai_gemini
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="Upload owner", email=f"up{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="Upload Shop", currency="usd", currency_exponent=2, timezone="Africa/Monrovia",
                             subscription_status="active", plan="simple", country="LR")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}

        async def upload(c, name, data=None):
            data = data if data is not None else (TEMPLATES / name).read_bytes()
            return await c.post("/api/v1/products/import/read", headers=H, files={"file": (name, data)})

        async def save(c, preview_rows, key=None):
            rows = [{"row_number": r["row_number"], "product_id": r["product_id"], **r["values"]} for r in preview_rows]
            return await c.post("/api/v1/products/import", headers={**H, "Idempotency-Key": key or uuid.uuid4().hex},
                                json={"rows": rows, "source": "file"})

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                # Already have rice (same name, no code): the upload must update it, not make a second one.
                rice = await c.post("/api/v1/products", headers={**H, "Idempotency-Key": uuid.uuid4().hex},
                                    json={"name": "White Rice 25kg", "selling_price_cents": 2500, "initial_stock": 10})
                assert rice.status_code == 201 and rice.json()["sku"].startswith("WHI-")  # manual products get a code too

                # An owner who types "Name: ... / Price: ..." blocks in the BusinessIQ box is read the same way.
                r = await c.post("/api/v1/products/import/typed", headers=H, json={"text": NOTES})
                assert r.status_code == 200, r.text
                p = r.json()
                assert p["counts"] == {"new": 3, "update": 1, "error": 0, "warning": 1}
                rice_row = p["rows"][0]
                assert rice_row["status"] == "update" and rice_row["match"]["by"] == "name"
                assert any("only used if it has no stock yet" in i["message"] for i in rice_row["issues"])  # stock is never added twice
                sardines = p["rows"][2]["values"]
                assert sardines == {**sardines, "selling_price": "1.50", "cost_price": "1.00", "opening_stock": "200", "unit": "Tin"}

                key = uuid.uuid4().hex
                saved = await save(c, p["rows"], key)
                assert saved.status_code == 200, saved.text
                assert (saved.json()["created"], saved.json()["updated"]) == (3, 1)
                again = await save(c, p["rows"], key)  # retry after a dropped connection
                assert again.json()["created"] == 0 and again.json()["skipped"] == 3

                async with AsyncSessionLocal() as db:
                    products = (await db.execute(select(Product).where(Product.organization_id == o.id))).scalars().all()
                    assert len(products) == 4
                    by = {x.name: x for x in products}
                    assert by["White Rice 25kg"].stock_quantity == 10 and by["White Rice 25kg"].selling_price_cents == 2700
                    assert by["Sardines in tomato sauce"].stock_quantity == 200
                    assert by["Biscuits"].sku.startswith("BIS-") and by["Cooking Oil 5L"].sku.startswith("COO-")
                    assert len({x.sku for x in products}) == 4
                    moves = await db.scalar(select(func.count(InventoryTransaction.id)).where(InventoryTransaction.organization_id == o.id))
                    assert moves == 4  # 1 manual opening stock + 3 imported, none for the update

                # Uploading the same list again (as Excel this time) only updates; no new products, no stock.
                p2 = (await upload(c, "businessiq-products-excel.xlsx")).json()
                assert p2["counts"]["new"] == 0 and p2["counts"]["update"] == 4
                s2 = (await save(c, p2["rows"])).json()
                assert (s2["created"], s2["updated"]) == (0, 4)
                async with AsyncSessionLocal() as db:
                    assert await db.scalar(select(func.sum(Product.stock_quantity)).where(Product.organization_id == o.id)) == 360

                # Word and PDF read the same products.
                for name in ("businessiq-products-word.docx", "businessiq-products-sample.pdf"):
                    rr = (await upload(c, name)).json()
                    assert [x["values"]["name"] for x in rr["rows"]][:4] == ["White Rice 25kg", "Cooking Oil 5L", "Sardines in tomato sauce", "Biscuits"]

                # Problems are shown, not saved: missing price, bad number, the same product twice.
                bad = (await upload(c, "mine.txt", b"Name: Tea\nPrice: \n\nName: Sugar\nPrice: abc\n\nName: Salt\nPrice: 300\n\nName: salt\nPrice: 300\n")).json()
                assert bad["counts"]["error"] == 3
                msgs = [i["message"] for r in bad["rows"] for i in r["issues"] if i["level"] == "error"]
                assert "Add the selling price" in msgs and any("is not a number" in m for m in msgs) and any("twice (also row 3)" in m for m in msgs)
                # The owner fixes the rows in the preview and checks again.
                fixed = [dict(r["values"], row_number=r["row_number"]) for r in bad["rows"][:3]]
                fixed[0]["selling_price"] = "800"; fixed[1]["selling_price"] = "1500"
                chk = (await c.post("/api/v1/products/import/check", headers=H, json={"rows": fixed})).json()
                assert chk["counts"]["error"] == 0 and chk["counts"]["new"] == 3

                # Free sentences: the AI reads them (rules first, AI only when stuck), and those rows are marked.
                async def fake_json(system, parts, schema, max_tokens=1024):
                    return {"products": [{"name": "Sugar 1kg", "selling_price": "1500", "opening_stock": "20", "unit": "bag"}],
                            "problems": []}
                monkeypatch.setattr(ai_gemini, "gemini_json", fake_json)
                monkeypatch.setattr(settings, "gemini_api_key", "fake")
                monkeypatch.setattr(settings, "ai_provider", "gemini")
                ai = (await upload(c, "notes.txt", b"I have 20 bags of sugar 1kg, I sell each at 1500\n")).json()
                assert ai["used_ai"] and ai["rows"][0]["values"]["name"] == "Sugar 1kg"
                assert any("Read by AI" in i["message"] for i in ai["rows"][0]["issues"])

                # Files it cannot read get a plain explanation.
                assert (await upload(c, "old.xls", b"\xd0\xcf\x11\xe0")).status_code == 422

                # Typed in BusinessIQ, one per line: only the line that needs help is held back.
                typed = (await c.post("/api/v1/products/import/typed", headers=H, json={
                    "text": "Tea leaves 250g, 3.50, 40 packs, 2.80\nMatches, 0.10, 500\nSoap bar\nCandles 0.20 100"})).json()
                assert [x["status"] for x in typed["rows"]] == ["new", "new", "error", "new"]
                tea = typed["rows"][0]["values"]
                assert tea == {**tea, "selling_price": "3.50", "opening_stock": "40", "cost_price": "2.80"} and tea["unit"].lower() == "pack"
                assert typed["rows"][2]["issues"][0]["message"] == "Add the selling price"
                assert typed["rows"][3]["values"]["opening_stock"] == "100"
                none = await c.post("/api/v1/products/import/typed", headers=H, json={"text": "# nothing here\n"})
                assert none.status_code == 422 and "one product per line" in none.json()["detail"]
                monkeypatch.setattr(settings, "ai_provider", "none")
                empty = await upload(c, "empty.txt", b"\n\n")
                assert empty.status_code == 422 and "No products were found" in empty.json()["detail"]
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())


def test_ai_product_entry_is_growth_and_up(monkeypatch):
    async def run():
        import io
        import httpx
        from openpyxl import load_workbook
        from sqlalchemy import func, select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.organization import Organization
        from app.models.product import Product
        from app.models.role import Role, UserRole
        from app.models.user import OrganizationUser, User
        from app.services import ai_gemini
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="AI owner", email=f"ai{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="AI Shop", currency="usd", currency_exponent=2, timezone="Africa/Monrovia",
                             subscription_status="active", plan="simple", country="LR")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        said = []

        async def fake_json(system, parts, schema, max_tokens=1024):
            said.append(parts[0]["text"])
            products = [
                {"name": "Rice", "category": "Groceries", "opening_stock": "100", "unit": "bag", "cost_price": "20", "selling_price": "27"},
                {"name": "Cooking Oil", "category": "Groceries", "opening_stock": "50", "unit": "carton", "cost_price": "15", "selling_price": "20"},
                {"name": "Sardines", "category": "Canned Food", "opening_stock": "200", "unit": "tin", "cost_price": "1", "selling_price": "1.50"},
                {"name": "Biscuits", "category": "Snacks", "opening_stock": "100", "unit": "pack", "cost_price": "2"},
            ]
            questions = ["What price do you sell the biscuits for?"]
            if "Message 2" in parts[0]["text"]:
                products[3]["selling_price"] = "3"
                questions = []
            return {"products": products, "questions": questions, "reply": "I found 4 products."}

        monkeypatch.setattr(ai_gemini, "gemini_json", fake_json)
        monkeypatch.setattr(settings, "gemini_api_key", "fake")
        monkeypatch.setattr(settings, "ai_provider", "gemini")
        old = settings.billing_enabled
        msg = ("I want to add: 100 bags of rice, purchase price $20 each, selling price $27, category groceries. "
               "50 cartons of cooking oil, $15 each, sell $20. 200 tins of sardines, $1 each, sell $1.50, canned food. "
               "100 packs of biscuits, $2 each, snacks.")
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                # Starter ($5) does not include it: refused by the server, not just hidden.
                monkeypatch.setattr(settings, "billing_enabled", True)
                r = await c.post("/api/v1/products/ai/read", headers=H, json={"messages": [msg]})
                assert r.status_code == 402 and r.headers.get("x-required-plan") == "full"
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.plan = "full"; await db.commit()

                first = (await c.post("/api/v1/products/ai/read", headers=H, json={"messages": [msg]})).json()
                assert first["counts"] == {"new": 3, "update": 0, "error": 1, "warning": 0}
                assert first["questions"] == ["What price do you sell the biscuits for?"]
                assert [r["values"]["name"] for r in first["rows"]] == ["Rice", "Cooking Oil", "Sardines", "Biscuits"]
                assert not any("Read by AI" in i["message"] for r in first["rows"] for i in r["issues"])

                # The owner answers; the whole conversation is read again.
                second = (await c.post("/api/v1/products/ai/read", headers=H, json={"messages": [msg, "Biscuits sell for $3"]})).json()
                assert second["counts"]["error"] == 0 and second["questions"] == []
                assert "Message 2: Biscuits sell for $3" in said[-1]

                rows = [{"row_number": r["row_number"], "product_id": r["product_id"], **r["values"]} for r in second["rows"]]
                key = uuid.uuid4().hex
                saved = await c.post("/api/v1/products/import", headers={**H, "Idempotency-Key": key}, json={"rows": rows, "source": "chat"})
                assert saved.status_code == 200 and saved.json()["created"] == 4
                retry = await c.post("/api/v1/products/import", headers={**H, "Idempotency-Key": key}, json={"rows": rows, "source": "chat"})
                assert retry.json()["created"] == 0
                async with AsyncSessionLocal() as db:
                    assert await db.scalar(select(func.count(Product.id)).where(Product.organization_id == o.id)) == 4
                    assert await db.scalar(select(func.sum(Product.stock_quantity)).where(Product.organization_id == o.id)) == 450

                # An Excel copy for the owner's records.
                x = await c.post("/api/v1/products/export-list", headers=H, json={"rows": [r["values"] for r in second["rows"]]})
                assert x.status_code == 200
                ws = load_workbook(io.BytesIO(x.content)).active
                assert ws["A1"].value == "Name" and ws["A5"].value == "Biscuits" and ws["D5"].value == "3.00"
        finally:
            settings.billing_enabled = old
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    asyncio.run(run())
