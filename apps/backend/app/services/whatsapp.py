"""WhatsApp bookkeeping: a shop owner texts or voice-notes a sale or expense, BusinessIQ
reads it, shows what it understood, and saves it only after the owner replies YES.

Everything is saved through the same services as the app (stock, ledger, idempotency),
so a WhatsApp sale is indistinguishable from one typed on the Sales screen. The sender
must be a connected team member, and their role must allow the action.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import secrets
import uuid
from datetime import date, datetime, timedelta
from difflib import SequenceMatcher
from zoneinfo import ZoneInfo

import httpx
from fastapi import HTTPException
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.customer import Customer
from app.models.expenses import ExpenseCategory
from app.models.organization import Organization
from app.models.product import Product
from app.models.sales import Sale
from app.models.user import User
from app.models.whatsapp import WhatsAppLink, WhatsAppMessage
from app.permissions import OrgContext, get_org_context
from app.plans import cheapest_plan_with, features_for
from app.services import ai_gemini
from app.services.monitor import record_problem

logger = logging.getLogger(__name__)

FEATURE = "voice_bookkeeping"
CODE_MINUTES = 15
PENDING_MINUTES = 30
MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_LINES = 15

YES = {"yes", "y", "ok", "okay", "confirm", "save", "yego", "oui", "ndiyo", "sawa", "👍", "✅"}
NO = {"no", "n", "cancel", "stop", "oya", "non", "hapana", "❌"}
HELP = {"help", "menu", "hi", "hello", "start", "?", "muraho", "bonjour"}
PAY_WORDS = {"cash": "cash", "mobile_money": "mobile money", "card": "card", "bank": "bank", "other": "other"}


# ---------------------------------------------------------------- Meta Graph API

def _graph(path: str) -> str:
    return f"https://graph.facebook.com/{settings.whatsapp_graph_version}/{path}"


async def send_text(to: str, body: str) -> None:
    """Reply on WhatsApp (allowed for 24 hours after the person's last message)."""
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post(
            _graph(f"{settings.whatsapp_phone_number_id}/messages"),
            headers={"Authorization": f"Bearer {settings.whatsapp_token}"},
            json={"messaging_product": "whatsapp", "to": to, "type": "text", "text": {"preview_url": False, "body": body[:4000]}},
        )
    if r.status_code >= 400:
        logger.warning("WhatsApp send failed: %s %s", r.status_code, r.text[:300])
        await record_problem("server", "whatsapp send", f"wa_{r.status_code}", "Could not send a WhatsApp reply")


async def download_media(media_id: str) -> tuple[bytes, str]:
    """A voice note's bytes and type. Meta gives a short-lived URL that needs the token."""
    headers = {"Authorization": f"Bearer {settings.whatsapp_token}"}
    async with httpx.AsyncClient(timeout=30) as client:
        meta = await client.get(_graph(media_id), headers=headers)
        meta.raise_for_status()
        info = meta.json()
        if int(info.get("file_size") or 0) > MAX_AUDIO_BYTES:
            raise ValueError("too large")
        r = await client.get(info["url"], headers=headers)
        r.raise_for_status()
    return r.content[:MAX_AUDIO_BYTES], (info.get("mime_type") or "audio/ogg").split(";")[0]


def valid_signature(raw: bytes, header: str | None) -> bool:
    """True when Meta signed this webhook with our app secret."""
    if not header or not header.startswith("sha256=") or not settings.whatsapp_app_secret:
        return False
    expected = hmac.new(settings.whatsapp_app_secret.encode(), raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header.removeprefix("sha256="))


# ---------------------------------------------------------------- linking

def code_hash(code: str) -> str:
    return hashlib.sha256(f"wa-link:{code}".encode()).hexdigest()


def digits(phone: str) -> str:
    return re.sub(r"\D", "", phone or "")


def mask(phone: str | None) -> str | None:
    if not phone:
        return None
    return f"+{phone[:3]} ••• ••• {phone[-3:]}" if len(phone) > 6 else f"+{phone}"


async def new_link_code(db: AsyncSession, ctx: OrgContext) -> tuple[str, datetime]:
    """A fresh 6-digit code for this member (replaces any earlier code)."""
    now = datetime.utcnow()
    for _ in range(10):
        code = f"{secrets.randbelow(10**6):06d}"
        clash = await db.scalar(select(WhatsAppLink.id).where(
            WhatsAppLink.code_hash == code_hash(code), WhatsAppLink.code_expires_at > now))
        if clash is None:
            break
    link = await db.scalar(select(WhatsAppLink).where(
        WhatsAppLink.organization_id == ctx.organization_id, WhatsAppLink.user_id == ctx.user.id))
    if link is None:
        link = WhatsAppLink(organization_id=ctx.organization_id, user_id=ctx.user.id)
        db.add(link)
    link.code_hash = code_hash(code)
    link.code_expires_at = now + timedelta(minutes=CODE_MINUTES)
    await db.commit()
    return code, link.code_expires_at


async def _claim_code(db: AsyncSession, phone: str, code: str) -> WhatsAppLink | None:
    link = await db.scalar(select(WhatsAppLink).where(
        WhatsAppLink.code_hash == code_hash(code), WhatsAppLink.code_expires_at > datetime.utcnow()))
    if link is None:
        return None
    # One business per number: connecting here disconnects it elsewhere.
    await db.execute(update(WhatsAppLink).where(WhatsAppLink.phone == phone, WhatsAppLink.id != link.id)
                     .values(phone=None, verified_at=None))
    link.phone = phone
    link.verified_at = datetime.utcnow()
    link.code_hash = None
    link.code_expires_at = None
    await db.commit()
    return link


# ---------------------------------------------------------------- money and text

def money(cents: int, currency: str, exponent: int) -> str:
    value = cents / 100
    text = f"{value:,.{exponent}f}" if exponent else f"{round(value):,}"
    return f"{currency.upper()} {text}"


def to_cents(amount: float | int | None, exponent: int) -> int:
    """'1500' said by the owner (main units) → stored hundredths, rounded to the currency."""
    if amount is None:
        return 0
    value = round(float(amount), exponent)
    return int(round(value * 100))


def whatsapp_markdown(text: str) -> str:
    text = re.sub(r"\*\*(.+?)\*\*", r"*\1*", text)
    text = re.sub(r"^#+\s*", "", text, flags=re.M)
    return text.strip()


def help_text(business: str) -> str:
    return (
        f"*BusinessIQ for {business}*\n\n"
        "Send me what happened, by text or voice note:\n"
        "• _sold 2 cooking oil and 1 sugar, cash_\n"
        "• _sold 3 bread 500 each mobile money_\n"
        "• _Jean took 1 sugar, will pay Friday_\n"
        "• _paid transport 2000_\n\n"
        "Or ask a question:\n"
        "• _how much did I sell today?_\n"
        "• _what is running low?_\n\n"
        "I show you what I understood first. Reply *YES* to save or *NO* to cancel."
    )


# ---------------------------------------------------------------- understanding a message

PARSE_SCHEMA = {
    "type": "object",
    "properties": {
        "intent": {"type": "string", "enum": ["sale", "expense", "question", "help", "other"]},
        "transcript": {"type": "string", "description": "What the person said or wrote, in their words."},
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Product as the person said it, without quantity or price."},
                    "quantity": {"type": "number"},
                    "unit_price": {"type": "number", "description": "Price for one, if said. 0 if not said."},
                },
                "required": ["name", "quantity"],
            },
        },
        "payment": {"type": "string", "enum": ["cash", "mobile_money", "card", "bank", "credit", "unknown"]},
        "customer": {"type": "string", "description": "Customer name if one was said, else empty."},
        "amount": {"type": "number", "description": "Expense amount in main currency units."},
        "category": {"type": "string", "description": "Best matching expense category from the list, else empty."},
        "description": {"type": "string", "description": "Short expense description, e.g. 'Transport to market'."},
        "date": {"type": "string", "description": "YYYY-MM-DD if a day other than today was said, else empty."},
        "question": {"type": "string"},
    },
    "required": ["intent", "transcript"],
}


def parse_prompt(business: str, currency: str, today: date, categories: list[str]) -> str:
    return (
        f"You read WhatsApp messages from the owner or staff of {business}, a shop that keeps its books in BusinessIQ. "
        f"Money is in {currency.upper()}. Today is {today.isoformat()} ({today.strftime('%A')}). "
        "Messages may be in English, Kinyarwanda, French, Swahili or a mix, by text or voice note.\n"
        "Decide the intent:\n"
        "- sale: something was sold (sold, sale, nagurishije, vendu, customer bought/took...).\n"
        "- expense: the business paid for something (paid rent, transport, electricity, salary...).\n"
        "- question: they ask about their business numbers, stock, customers or for advice.\n"
        "- help: greeting or asking what they can do. other: anything else.\n"
        "Rules: amounts are in main currency units (2k or 2,000 = 2000; 1.5k = 1500). "
        "For a sale list every product with its quantity (default 1) and the price for one if said "
        "('3 bread 1500' usually means 500 each when 1500 is a total; use judgement and put the price for ONE). "
        "payment: cash, mobile_money (MoMo, MTN, Airtel, mobile), card, bank, or credit when the customer will pay later "
        "(took, owes, will pay, on credit, ideni); unknown if not said. "
        f"Expense categories: {', '.join(categories) or 'none yet'}; pick the closest for category. "
        "Never invent products, prices or names that were not said."
    )


async def understand(org: Organization, today: date, categories: list[str], text: str | None, audio: tuple[bytes, str] | None) -> dict:
    parts: list[dict] = []
    if audio:
        parts.append({"inlineData": {"mimeType": audio[1], "data": base64.b64encode(audio[0]).decode()}})
        parts.append({"text": "This is a voice note. Transcribe it into transcript, then fill the rest."})
    if text:
        parts.append({"text": text})
    return await ai_gemini.gemini_json(parse_prompt(org.name, org.currency, today, categories), parts, PARSE_SCHEMA)


# ---------------------------------------------------------------- matching to the catalogue

def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower()).strip()


def _score(query: str, name: str) -> float:
    q, n = _norm(query), _norm(name)
    if not q or not n:
        return 0.0
    q_tokens = [t for t in q.split() if len(t) > 1] or q.split()
    n_tokens = set(n.split())
    hits = sum(1 for t in q_tokens if t in n_tokens or any(w.startswith(t) or t.startswith(w) for w in n_tokens if len(w) > 2))
    overlap = hits / len(q_tokens)
    return 0.6 * overlap + 0.4 * SequenceMatcher(None, q, n).ratio()


async def match_products(db: AsyncSession, org_id: uuid.UUID, name: str) -> list[tuple[Product, float]]:
    tokens = [t for t in _norm(name).split() if len(t) > 2][:6] or _norm(name).split()[:3]
    if not tokens:
        return []
    rows = (await db.execute(
        select(Product).where(
            Product.organization_id == org_id,
            Product.is_active.is_(True),
            or_(*[Product.name.ilike(f"%{t}%") for t in tokens]),
        ).limit(300)
    )).scalars().all()
    scored = sorted(((p, _score(name, p.name)) for p in rows), key=lambda x: x[1], reverse=True)
    return [s for s in scored if s[1] >= 0.4][:5]


def _choose(matches: list[tuple[Product, float]]) -> Product | None:
    """The product meant, or None when it's unclear (nothing close, or two equally close)."""
    if not matches:
        return None
    if len(matches) > 1 and matches[0][1] - matches[1][1] < 0.06 and matches[0][1] < 0.95:
        return None
    return matches[0][0]


# ---------------------------------------------------------------- building a preview

async def _org_today(org: Organization) -> date:
    return datetime.now(ZoneInfo(org.timezone or "UTC")).date()


def _day(value: str | None, today: date) -> date:
    try:
        d = date.fromisoformat((value or "").strip())
    except ValueError:
        return today
    return d if today - timedelta(days=31) <= d <= today else today


async def preview_sale(db: AsyncSession, ctx: OrgContext, org: Organization, parsed: dict, today: date) -> tuple[str, dict | None]:
    from app.routers.sales import SaleQuoteIn, quote_sale  # the app's own price, stock and tax rules

    items = (parsed.get("items") or [])[:MAX_LINES]
    if not items:
        return "I understood a sale but not which products. Try: _sold 2 sugar and 1 rice, cash_", None
    chosen: list[tuple[Product, int, float]] = []
    missing: list[str] = []
    for index, it in enumerate(items):
        qty = int(round(float(it.get("quantity") or 1)))
        if qty <= 0:
            continue
        if it.get("product_id"):  # chosen earlier from a numbered list
            product = await db.get(Product, uuid.UUID(it["product_id"]))
            if product is None or product.organization_id != ctx.organization_id:
                missing.append(str(it.get("name")))
                continue
            chosen.append((product, qty, float(it.get("unit_price") or 0)))
            continue
        matches = await match_products(db, ctx.organization_id, str(it.get("name") or ""))
        product = _choose(matches)
        if product is None and matches:
            # Several products fit: ask which one, by number. The rest of the sale waits.
            options = "\n".join(f"*{n}*. {m[0].name}" for n, m in enumerate(matches, 1))
            question = (f"Which *{it.get('name')}*?\n{options}\n\nReply with the number "
                        f"(or send the sale again with the full product name).")
            return question, {"type": "choose", "parsed": parsed, "item": index, "options": [str(m[0].id) for m in matches]}
        if product is None:
            missing.append(str(it.get("name")))
            continue
        chosen.append((product, qty, float(it.get("unit_price") or 0)))
    if missing:
        return ("Nothing is saved yet. I couldn't find these in your products: "
                + ", ".join(f"*{m}*" for m in missing)
                + ".\nSend the sale again using the product name as it is in BusinessIQ."), None
    if not chosen:
        return "I understood a sale but not the quantities. Try: _sold 2 sugar, cash_", None

    try:
        quote = await quote_sale(SaleQuoteIn(items=[{"product_id": p.id, "quantity": q} for p, q, _ in chosen]), ctx, db)
    except HTTPException as exc:
        return f"I can't record that sale: {exc.detail}.", None

    cur, exp = ctx.currency, ctx.currency_exponent
    lines, notes = [], []
    for line, (_, qty, said) in zip(quote.items, chosen):
        lines.append(f"• {line.quantity} × {line.product_name} @ {money(line.unit_price_cents, cur, exp)} = {money(line.line_total_cents, cur, exp)}")
        if said and abs(to_cents(said, exp) - line.unit_price_cents) >= 100:
            notes.append(f"You said {money(to_cents(said, exp), cur, exp)} for {line.product_name}; your price list says "
                         f"{money(line.unit_price_cents, cur, exp)}. I'll use the price list (change it in Products).")

    method = parsed.get("payment") or "unknown"
    customer_name = (parsed.get("customer") or "").strip()
    customer_id, new_customer = None, None
    if customer_name:
        found = (await db.execute(select(Customer).where(
            Customer.organization_id == ctx.organization_id, func.lower(Customer.name) == customer_name.lower()))).scalars().first()
        if found is None:
            found = (await db.execute(select(Customer).where(
                Customer.organization_id == ctx.organization_id, Customer.name.ilike(f"%{customer_name}%")).limit(2))).scalars().all()
            found = found[0] if len(found) == 1 else None
        if found is not None:
            customer_id, customer_name = str(found.id), found.name
        else:
            new_customer = customer_name
    if method == "credit" and not customer_name:
        return "Who took the goods on credit? Send it again with the customer's name, e.g. _Jean took 1 sugar, will pay Friday_", None
    if new_customer and not ctx.can("customers.manage"):
        return f"{customer_name} isn't in your customers yet. Ask the owner to add them in BusinessIQ, then send the sale again.", None

    pay = "unknown" if method not in PAY_WORDS and method != "credit" else method
    if pay == "unknown":
        pay = "cash"
        notes.append("No payment method said: I'll record it as *cash*.")
    sale_day = _day(parsed.get("date"), today)
    head = "*Sale on credit*" if pay == "credit" else "*Sale*"
    when = "" if sale_day == today else " for " + sale_day.strftime("%a %d %b")
    text = "\n".join([
        f"{head}{when}",
        *lines,
        f"*Total: {money(quote.total_cents, cur, exp)}*" + (f" (tax {money(quote.tax_cents, cur, exp)})" if quote.tax_cents else ""),
        f"Customer: {customer_name}{' (new)' if new_customer else ''}" if customer_name else "Customer: walk-in",
        f"Paid by: {'not paid yet (on credit)' if pay == 'credit' else PAY_WORDS[pay]}",
        *([""] + notes if notes else []),
        "",
        "Reply *YES* to save or *NO* to cancel.",
    ])
    pending = {
        "type": "sale",
        "items": [{"product_id": str(p.id), "quantity": q} for p, q, _ in chosen],
        "method": pay,
        "total_cents": quote.total_cents,
        "customer_id": customer_id,
        "new_customer": new_customer,
        "sale_date": sale_day.isoformat(),
    }
    return text, pending


async def preview_expense(db: AsyncSession, ctx: OrgContext, parsed: dict, today: date) -> tuple[str, dict | None]:
    cur, exp = ctx.currency, ctx.currency_exponent
    amount = to_cents(parsed.get("amount"), exp)
    if amount <= 0:
        return "How much was paid? Try: _paid transport 2000_", None
    cats = (await db.execute(select(ExpenseCategory).where(ExpenseCategory.organization_id == ctx.organization_id))).scalars().all()
    if not cats:
        return "Add an expense category in BusinessIQ → Expenses first, then send it again.", None
    wanted = _norm(parsed.get("category") or parsed.get("description") or "")
    best = max(cats, key=lambda c: (_norm(c.name) == wanted, _score(wanted, c.name)))
    if _score(wanted, best.name) < 0.4 and _norm(best.name) != wanted:
        best = next((c for c in cats if _norm(c.name) in {"other", "others", "miscellaneous", "general"}), best)
    method = parsed.get("payment") if parsed.get("payment") in PAY_WORDS else "cash"
    day = _day(parsed.get("date"), today)
    description = (parsed.get("description") or best.name).strip()[:200]
    when = "" if day == today else " for " + day.strftime("%a %d %b")
    text = "\n".join([
        f"*Expense*{when}",
        f"• {description}: *{money(amount, cur, exp)}*",
        f"Category: {best.name}",
        f"Paid by: {PAY_WORDS[method]}",
        "",
        "Reply *YES* to save or *NO* to cancel.",
    ])
    return text, {"type": "expense", "amount_cents": amount, "category_id": str(best.id), "method": method,
                  "description": description, "incurred_at": day.isoformat()}


# ---------------------------------------------------------------- saving after YES

async def save_pending(db: AsyncSession, ctx: OrgContext, msg: WhatsAppMessage) -> str:
    from app.services.expenses_service import create_expense
    from app.services.sales_service import SaleItemInput, SalePaymentInput, create_sale

    p = msg.pending or {}
    cur, exp = ctx.currency, ctx.currency_exponent
    key = f"wa:{msg.wa_message_id}"[:128]
    if p.get("type") == "sale":
        if not ctx.can("sales.create"):
            return "Your role can't record sales."
        customer_id = uuid.UUID(p["customer_id"]) if p.get("customer_id") else None
        if customer_id is None and p.get("new_customer"):
            customer = Customer(organization_id=ctx.organization_id, name=p["new_customer"][:120])
            db.add(customer)
            await db.flush()
            customer_id = customer.id
        payments = [] if p["method"] == "credit" else [SalePaymentInput(p["method"], int(p["total_cents"]))]
        sale, _ = await create_sale(
            db,
            organization_id=ctx.organization_id,
            user_id=ctx.user.id,
            items=[SaleItemInput(uuid.UUID(i["product_id"]), int(i["quantity"])) for i in p["items"]],
            payments=payments,
            customer_id=customer_id,
            notes="Recorded by WhatsApp",
            sale_date=date.fromisoformat(p["sale_date"]),
            idempotency_key=key,
        )
        msg.result_id = sale.id
        today = await _org_today(await db.get(Organization, ctx.organization_id))
        n, total = (await db.execute(select(func.count(Sale.id), func.coalesce(func.sum(Sale.total_cents), 0)).where(
            Sale.organization_id == ctx.organization_id, Sale.sale_date == today, Sale.status == "completed"))).one()
        return (f"✅ Saved sale *{sale.reference or ''}* for {money(sale.total_cents, cur, exp)}.\n"
                f"Today so far: {n} sales, {money(int(total), cur, exp)}.")
    if p.get("type") == "expense":
        if not ctx.can("expenses.create"):
            return "Your role can't record expenses."
        expense, _ = await create_expense(
            db,
            organization_id=ctx.organization_id,
            user_id=ctx.user.id,
            category_id=uuid.UUID(p["category_id"]),
            amount_cents=int(p["amount_cents"]),
            amount_paid_cents=int(p["amount_cents"]),
            payment_method=p["method"],
            incurred_at=date.fromisoformat(p["incurred_at"]),
            supplier_id=None,
            description=p["description"],
            notes="Recorded by WhatsApp",
            idempotency_key=key,
        )
        msg.result_id = expense.id
        return f"✅ Saved expense: {p['description']}, {money(int(p['amount_cents']), cur, exp)}."
    return "There was nothing to save."


# ---------------------------------------------------------------- questions

async def answer_question(db: AsyncSession, ctx: OrgContext, question: str) -> str:
    from app.routers.assistant import ChatMessage, ChatRequest, chat

    if not ctx.can("ai.use"):
        return "Your role can't ask the assistant questions."
    try:
        out = await chat(ChatRequest(messages=[ChatMessage(role="user", content=question[:2000])]), ctx, db)
    except HTTPException as exc:
        return str(exc.detail)
    except ai_gemini.GeminiBusy:
        return "The assistant is busy right now. Please ask again in a minute."
    except Exception:
        logger.exception("WhatsApp question failed")
        return "I couldn't answer that right now. Please try again, or open BusinessIQ."
    return whatsapp_markdown(out.reply)


# ---------------------------------------------------------------- the whole flow for one message

async def handle_message(db: AsyncSession, phone: str, message: dict) -> str | None:
    """Process one incoming WhatsApp message and return the reply (None = already handled)."""
    wa_id = str(message.get("id") or "")
    kind = message.get("type") or "other"
    text = ((message.get("text") or {}).get("body") or "").strip() if kind == "text" else None
    if not wa_id:
        return None
    inserted = await db.execute(
        insert(WhatsAppMessage).values(
            id=uuid.uuid4(), wa_message_id=wa_id, phone=phone, kind=kind if kind in {"text", "audio", "image", "document"} else "other",
            body=(text or None) and text[:2000], status="received", created_at=datetime.utcnow(),
        ).on_conflict_do_nothing(index_elements=["wa_message_id"]).returning(WhatsAppMessage.id)
    )
    row_id = inserted.scalar()
    await db.commit()
    if row_id is None:
        return None  # Meta delivered this message before
    msg = await db.get(WhatsAppMessage, row_id)

    async def done(reply: str, status: str = "replied", intent: str | None = None) -> str:
        msg.reply, msg.status = reply[:4000], status
        if intent:
            msg.intent = intent
        await db.commit()
        return reply

    link = await db.scalar(select(WhatsAppLink).where(WhatsAppLink.phone == phone, WhatsAppLink.verified_at.is_not(None)))
    code = re.fullmatch(r"(?i)\s*link\s*[:\-]?\s*(\d{6})\s*", text or "")
    if code:
        claimed = await _claim_code(db, phone, code.group(1))
        if claimed is None:
            return await done("That code is wrong or has expired. In BusinessIQ, open Settings → WhatsApp and get a new code.")
        org = await db.get(Organization, claimed.organization_id)
        msg.organization_id, msg.user_id = claimed.organization_id, claimed.user_id
        return await done(f"✅ This number is now connected to *{org.name}*.\n\n" + help_text(org.name))
    if link is None:
        return await done("Hello! This number isn't connected to a BusinessIQ shop yet. "
                          "In BusinessIQ, open Settings → WhatsApp, tap Connect, and send the code shown there.")

    msg.organization_id, msg.user_id = link.organization_id, link.user_id
    link.last_message_at = datetime.utcnow()
    org = await db.get(Organization, link.organization_id)
    user = await db.get(User, link.user_id)
    try:
        ctx = await get_org_context(str(link.organization_id), user, db)
    except HTTPException:
        link.verified_at, link.phone = None, None
        return await done("You're no longer a member of this business, so this number has been disconnected.")
    if FEATURE not in features_for(org.subscription_status, org.plan):
        plan = cheapest_plan_with(FEATURE)
        return await done(f"WhatsApp bookkeeping is part of the {plan.name} plan (${plan.price_usd}/month). "
                          "Upgrade on the Plan page in BusinessIQ to use it.")

    word = _norm(text or "").strip()
    is_number = bool(re.fullmatch(r"[1-9]", word))
    if word in YES or word in NO or is_number:
        pending = await db.scalar(
            select(WhatsAppMessage).where(
                WhatsAppMessage.phone == phone, WhatsAppMessage.status == "pending",
                WhatsAppMessage.organization_id == link.organization_id,
                WhatsAppMessage.created_at > datetime.utcnow() - timedelta(minutes=PENDING_MINUTES),
            ).order_by(WhatsAppMessage.created_at.desc()).limit(1).with_for_update()
        )
        if pending is None:
            return await done("There's nothing waiting to be saved. Send a sale or expense first.")
        if word in NO:
            pending.status = "cancelled"
            return await done("Cancelled. Nothing was saved.")
        choosing = (pending.pending or {}).get("type") == "choose"
        if choosing and not is_number:
            return await done("Reply with the number of the product you mean, or *NO* to cancel.")
        if is_number and not choosing:
            return await done("Reply *YES* to save or *NO* to cancel.")
        if choosing:
            state = pending.pending
            options = state.get("options") or []
            n = int(word)
            if n > len(options):
                return await done(f"Please reply with a number from 1 to {len(options)}.")
            parsed = state["parsed"]
            parsed["items"][state["item"]]["product_id"] = options[n - 1]
            pending.status = "resolved"
            reply, next_pending = await preview_sale(db, ctx, org, parsed, await _org_today(org))
            if next_pending:
                msg.pending = next_pending
                return await done(reply, "pending", "sale")
            return await done(reply, intent="sale")
        try:
            reply = await save_pending(db, ctx, pending)
            pending.status = "saved"
        except HTTPException as exc:
            await db.rollback()
            msg = await db.get(WhatsAppMessage, row_id)
            pending = await db.get(WhatsAppMessage, pending.id)
            pending.status = "error"
            return await done(f"Not saved: {exc.detail}")
        return await done(reply, "replied", "confirm")
    if word in HELP:
        return await done(help_text(org.name), intent="help")

    if kind in {"image", "document"}:
        return await done("Photos and files are coming soon. For now, add products in BusinessIQ → Products → Import, "
                          "and send sales here as text or voice notes.")
    if kind not in {"text", "audio"} or (kind == "text" and not text):
        return await done("I can read text and voice notes. " + "Send *help* to see examples.")
    if settings.ai_backend != "gemini":
        return await done("WhatsApp bookkeeping isn't switched on yet on the server.")

    audio = None
    if kind == "audio":
        try:
            audio = await download_media(str((message.get("audio") or {}).get("id") or ""))
        except Exception:
            logger.exception("Could not download a WhatsApp voice note")
            return await done("I couldn't open that voice note. Please send it again, or type the sale.")
    today = await _org_today(org)
    categories = [c for c in (await db.execute(
        select(ExpenseCategory.name).where(ExpenseCategory.organization_id == org.id))).scalars().all()]
    try:
        parsed = await understand(org, today, categories, text, audio)
    except ai_gemini.GeminiBusy:
        return await done("I'm busy right now. Please send that again in a minute.", "error")
    except Exception:
        logger.exception("Could not understand a WhatsApp message")
        await record_problem("server", "whatsapp understand", "ai_error", "Could not read a WhatsApp message",
                             organization_id=org.id, user_id=user.id)
        return await done("Sorry, I couldn't read that. Please try again, or type it like: _sold 2 sugar, cash_", "error")

    intent = parsed.get("intent") or "other"
    if kind == "audio":
        msg.body = (parsed.get("transcript") or "")[:2000] or None
    heard = f"🎤 _{msg.body}_\n\n" if kind == "audio" and msg.body else ""
    if intent == "sale":
        if not ctx.can("sales.create"):
            return await done("Your role can't record sales.", intent=intent)
        reply, pending = await preview_sale(db, ctx, org, parsed, today)
    elif intent == "expense":
        if not ctx.can("expenses.create"):
            return await done("Your role can't record expenses.", intent=intent)
        reply, pending = await preview_expense(db, ctx, parsed, today)
    elif intent == "question":
        answer = await answer_question(db, ctx, parsed.get("question") or msg.body or text or "")
        msg = await db.get(WhatsAppMessage, row_id)
        return await done(heard + answer, "answered", intent)
    else:
        return await done(heard + help_text(org.name), intent=intent)

    if pending:
        # A newer sale or expense replaces any older one still waiting for YES.
        await db.execute(update(WhatsAppMessage).where(
            WhatsAppMessage.phone == phone, WhatsAppMessage.status == "pending", WhatsAppMessage.id != row_id,
        ).values(status="cancelled"))
        msg.pending = pending
        return await done(heard + reply, "pending", intent)
    return await done(heard + reply, intent=intent)
