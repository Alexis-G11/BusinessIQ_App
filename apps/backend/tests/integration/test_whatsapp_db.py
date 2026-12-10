"""WhatsApp bookkeeping on a real database, with Meta and Gemini replaced by fakes.

Covers: connecting a number with a code, a sale shown first and saved only on YES,
stock and receipt from the normal sale service, duplicate webhooks, NO, expenses,
credit sales with a new customer, unclear products, strangers, bad signatures and plans.
"""
import asyncio
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)

SECRET = "test-app-secret"
PHONE = "250788000111"

PARSES = {
    "sold 2 cooking oil cash": {"intent": "sale", "transcript": "sold 2 cooking oil cash",
                                "items": [{"name": "cooking oil", "quantity": 2, "unit_price": 0}], "payment": "cash"},
    "sold 1 oil": {"intent": "sale", "transcript": "sold 1 oil", "items": [{"name": "oil", "quantity": 1}], "payment": "cash"},
    "sold 1 flying carpet": {"intent": "sale", "transcript": "x", "items": [{"name": "flying carpet", "quantity": 1}], "payment": "cash"},
    "paid transport 2000": {"intent": "expense", "transcript": "paid transport 2000", "amount": 2000,
                            "category": "Transport", "description": "Transport", "payment": "cash"},
    "jean took 1 sugar will pay friday": {"intent": "sale", "transcript": "x", "items": [{"name": "sugar", "quantity": 1}],
                                          "payment": "credit", "customer": "Jean"},
    "how much did i sell today": {"intent": "question", "transcript": "x", "question": "How much did I sell today?"},
}


def test_whatsapp_bookkeeping_flow(monkeypatch):
    async def run():
        import httpx
        from sqlalchemy import func, select
        from app.auth import AuthPayload, get_auth_payload
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.main import app
        from app.models.accounting import Account
        from app.models.customer import Customer
        from app.models.expenses import Expense
        from app.models.organization import Organization
        from app.models.product import Product
        from app.models.role import Role, UserRole
        from app.models.sales import Sale
        from app.models.user import OrganizationUser, User
        from app.models.whatsapp import WhatsAppMessage
        from app.services import ai_gemini
        from app.services import whatsapp as wa
        from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts

        sent: list[tuple[str, str]] = []

        async def fake_send(to, body):
            sent.append((to, body))

        async def fake_json(system, parts, schema, max_tokens=1024):
            text = " ".join(p.get("text", "") for p in parts if "text" in p).strip().lower()
            if any("inlineData" in p for p in parts):
                return PARSES["sold 2 cooking oil cash"] | {"transcript": "sold two cooking oil cash"}
            return PARSES.get(text, {"intent": "other", "transcript": text})

        async def fake_audio(media_id):
            return b"OggS-fake", "audio/ogg"

        monkeypatch.setattr(wa, "send_text", fake_send)
        monkeypatch.setattr(ai_gemini, "gemini_json", fake_json)
        monkeypatch.setattr(wa, "download_media", fake_audio)
        monkeypatch.setattr("app.routers.whatsapp.wa.send_text", fake_send)
        for key, value in {"whatsapp_token": "t", "whatsapp_phone_number_id": "111", "whatsapp_verify_token": "verify-me",
                           "whatsapp_app_secret": SECRET, "whatsapp_business_number": "+250 700 000 999",
                           "gemini_api_key": "fake", "ai_provider": "gemini"}.items():
            monkeypatch.setattr(settings, key, value)

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(select(Role).where(Role.name == "owner"))
            u = User(id=uuid.uuid4(), full_name="WA owner", email=f"wa{uuid.uuid4().hex[:10]}@example.com",
                     phone_number=f"+2507{uuid.uuid4().int % 10**8:08d}", phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            o = Organization(name="WA Shop", currency="rwf", currency_exponent=0, timezone="Africa/Kigali",
                             subscription_status="active", plan="full", country="RW")
            db.add_all([u, o]); await db.flush()
            db.add(OrganizationUser(organization_id=o.id, user_id=u.id, is_owner=True))
            db.add(UserRole(user_id=u.id, organization_id=o.id, role_id=owner.id))
            await seed_default_chart_of_accounts(db, o.id, commit=False)
            await db.commit()
            expense_account = await db.scalar(select(Account.id).where(Account.organization_id == o.id, Account.account_type == "expense").limit(1))
        app.dependency_overrides[get_auth_payload] = lambda: AuthPayload(user_id=u.id, email=u.email, aal="aal1")
        H = {"X-Organization-Id": str(o.id)}
        K = lambda: {**H, "Idempotency-Key": uuid.uuid4().hex}

        def hook(message: dict, phone=PHONE, secret=SECRET):
            body = json.dumps({"object": "whatsapp_business_account", "entry": [{"changes": [{"value": {
                "metadata": {"phone_number_id": "111"}, "messages": [{"from": phone, **message}]}}]}]}).encode()
            sig = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
            return body, {"X-Hub-Signature-256": sig, "Content-Type": "application/json"}

        counter = iter(range(10_000))

        async def say(c, text, phone=PHONE, wa_id=None):
            body, headers = hook({"id": wa_id or f"wamid.{uuid.uuid4().hex}", "type": "text", "text": {"body": text}}, phone)
            before = len(sent)
            r = await c.post("/api/v1/whatsapp/webhook", content=body, headers=headers)
            assert r.status_code == 200, r.text
            return sent[before:][-1][1] if len(sent) > before else None

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=60) as c:
                oil = (await c.post("/api/v1/products", json={"name": "Cooking Oil 5L", "selling_price_cents": 350000, "initial_stock": 20}, headers=K())).json()
                await c.post("/api/v1/products", json={"name": "Sugar 1kg", "selling_price_cents": 150000, "initial_stock": 30}, headers=K())
                await c.post("/api/v1/products", json={"name": "Olive Oil 1L", "selling_price_cents": 900000, "initial_stock": 5}, headers=K())
                r = await c.post("/api/v1/expense-categories", json={"name": "Transport", "account_id": str(expense_account)}, headers=H)
                assert r.status_code == 201, r.text

                # Meta's handshake.
                ok = await c.get("/api/v1/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "42"})
                assert ok.status_code == 200 and ok.text == "42"
                assert (await c.get("/api/v1/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1"})).status_code == 403

                st = (await c.get("/api/v1/whatsapp/status", headers=H)).json()
                assert st["enabled"] and st["included_in_plan"] and st["link"] is None

                # A stranger, and a forged webhook.
                assert "isn't connected" in await say(c, "sold 2 cooking oil cash")
                body, headers = hook({"id": "wamid.forged", "type": "text", "text": {"body": "hi"}}, secret="wrong")
                assert (await c.post("/api/v1/whatsapp/webhook", content=body, headers=headers)).status_code == 401

                # Connect the number.
                code = (await c.post("/api/v1/whatsapp/link", headers=H)).json()
                assert len(code["code"]) == 6 and code["whatsapp_url"].startswith("https://wa.me/250700000999?text=LINK%20")
                assert "wrong or has expired" in await say(c, "LINK 000000" if code["code"] != "000000" else "LINK 111111")
                assert "now connected to *WA Shop*" in await say(c, f"link {code['code']}")
                st = (await c.get("/api/v1/whatsapp/status", headers=H)).json()
                assert st["link"]["phone"].endswith("111")

                # A sale: shown first, saved only on YES, once.
                sale_id = f"wamid.sale.{uuid.uuid4().hex}"
                preview = await say(c, "sold 2 cooking oil cash", wa_id=sale_id)
                assert "2 × Cooking Oil 5L" in preview and "RWF 7,000" in preview and "YES" in preview
                async with AsyncSessionLocal() as db:
                    assert await db.scalar(select(func.count(Sale.id)).where(Sale.organization_id == o.id)) == 0
                assert await say(c, "sold 2 cooking oil cash", wa_id=sale_id) is None  # Meta resent it
                saved = await say(c, "YES")
                assert "Saved sale" in saved and "RWF 7,000" in saved and "Today so far: 1 sales" in saved
                assert "nothing waiting" in await say(c, "yes")
                async with AsyncSessionLocal() as db:
                    sale = await db.scalar(select(Sale).where(Sale.organization_id == o.id))
                    assert sale.total_cents == 700000 and sale.notes == "Recorded by WhatsApp"
                    assert (await db.get(Product, uuid.UUID(oil["id"]))).stock_quantity == 18

                # Voice note: same flow, and the reply shows what was heard.
                voice = await say_audio(c, hook, sent)
                assert voice.startswith("🎤 _sold two cooking oil cash_") and "Cooking Oil 5L" in voice
                assert "Cancelled" in await say(c, "no")

                # Unclear and unknown products are never guessed.
                unclear = await say(c, "sold 1 oil")
                assert "Which *oil*?" in unclear and "Cooking Oil 5L" in unclear and "Olive Oil 1L" in unclear
                assert "Reply with the number" in await say(c, "yes")
                assert "number from 1 to" in await say(c, "7")
                olive_no = 1 if unclear.index("Olive Oil") < unclear.index("Cooking Oil") else 2
                picked = await say(c, str(olive_no))
                assert "1 × Olive Oil 1L" in picked and "YES" in picked
                assert "Saved sale" in await say(c, "yes")
                assert "couldn't find" in await say(c, "sold 1 flying carpet")

                # Expense.
                exp_preview = await say(c, "paid transport 2000")
                assert "Expense" in exp_preview and "RWF 2,000" in exp_preview and "Category: Transport" in exp_preview
                assert "Saved expense" in await say(c, "ok")
                async with AsyncSessionLocal() as db:
                    assert await db.scalar(select(func.count(Expense.id)).where(Expense.organization_id == o.id)) == 1

                # Credit sale to a new customer.
                credit = await say(c, "jean took 1 sugar will pay friday")
                assert "on credit" in credit and "Customer: Jean (new)" in credit
                assert "Saved sale" in await say(c, "yego")
                async with AsyncSessionLocal() as db:
                    jean = await db.scalar(select(Customer).where(Customer.organization_id == o.id, Customer.name == "Jean"))
                    owed = await db.scalar(select(Sale).where(Sale.customer_id == jean.id))
                    assert owed.payment_status == "unpaid" and owed.amount_paid_cents == 0

                # Questions go to the business assistant; its **bold** becomes WhatsApp *bold*.
                import types
                import app.routers.assistant as assistant_router
                async def fake_chat(body, ctx, db):
                    assert body.messages[-1].content == "How much did I sell today?"
                    return types.SimpleNamespace(reply="### Today\nYou sold **RWF 10,500** today.")
                monkeypatch.setattr(assistant_router, "chat", fake_chat)
                answer = await say(c, "how much did i sell today")
                assert answer == "Today\nYou sold *RWF 10,500* today."

                assert "BusinessIQ for WA Shop" in await say(c, "help")

                # Plans: Simple Business doesn't include it.
                monkeypatch.setattr(settings, "billing_enabled", True)
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.plan = "simple"; await db.commit()
                assert "Full Business" in await say(c, "sold 2 cooking oil cash")
                assert (await c.post("/api/v1/whatsapp/link", headers=H)).status_code == 402
                monkeypatch.setattr(settings, "billing_enabled", False)
                async with AsyncSessionLocal() as db:
                    org = await db.get(Organization, o.id); org.plan = "full"; await db.commit()

                # Disconnect.
                assert (await c.delete("/api/v1/whatsapp/link", headers=H)).status_code == 204
                ans = await say(c, "help")
                assert "isn't connected" in ans, [m[1][:60] for m in sent[-4:]]
                async with AsyncSessionLocal() as db:
                    n = await db.scalar(select(func.count(WhatsAppMessage.id)).where(WhatsAppMessage.phone == PHONE))
                    assert n >= 15
        finally:
            app.dependency_overrides.pop(get_auth_payload, None)
            await engine.dispose()

    async def say_audio(c, hook, sent):
        body, headers = hook({"id": f"wamid.audio.{uuid.uuid4().hex}", "type": "audio", "audio": {"id": "media1", "mime_type": "audio/ogg"}})
        before = len(sent)
        assert (await c.post("/api/v1/whatsapp/webhook", content=body, headers=headers)).status_code == 200
        return sent[before:][-1][1]

    asyncio.run(run())
