"""The Stock page: Running low, Buy more (pending arrivals) and All stock, plus stock alert emails."""
import re
import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import File, UploadFile, APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.models.organization import Organization
from app.models.product import Product
from app.models.stock_orders import StockAlertLog, StockAlertSettings, StockOrder
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today
from app.services import stock_notify
from app.services import stock_orders as so
from app.services.audit import record_audit_event
from app.services.email_sender import EmailError  # noqa: F401
from app.services.sms_sender import clean_phone, sms_ready

router = APIRouter(prefix="/api/v1/stock", tags=["stock"])
cron_router = APIRouter(prefix="/api/v1/stock", tags=["stock"])

EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


# ---------------------------------------------------------------- All stock

@router.get("/items")
async def stock_items(
    show: Literal["all", "in", "low", "out", "pending"] = "all",
    q: str | None = Query(default=None, max_length=100),
    category_id: uuid.UUID | None = None,
    product_id: uuid.UUID | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    return await so.stock_list(db, ctx.organization_id, today, show=show, q=q, category_id=category_id,
                               product_id=product_id, limit=limit, offset=offset)


class AlertAtIn(BaseModel):
    alert_at: int = Field(ge=0, le=1_000_000_000)


@router.patch("/items/{product_id}/alert-at")
async def set_alert_at(
    product_id: uuid.UUID, body: AlertAtIn,
    ctx: OrgContext = Depends(require_permission("inventory.adjust")),
    db: AsyncSession = Depends(get_db),
):
    """"Alert me at": when stock reaches this number, the product shows as running low."""
    p = await db.scalar(select(Product).where(Product.id == product_id, Product.organization_id == ctx.organization_id))
    if p is None:
        raise HTTPException(404, "Product not found")
    old = p.reorder_level
    p.reorder_level = body.alert_at
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="product.alert_at",
                       target_type="product", target_id=p.id, details={"from": old, "to": body.alert_at})
    await db.commit()
    return {"product_id": str(p.id), "alert_at": p.reorder_level,
            "status": so.stock_status(int(p.stock_quantity or 0), p.reorder_level)}


# ---------------------------------------------------------------- Running low

@router.get("/low")
async def low_stock(
    limit: int = Query(default=200, ge=1, le=500),
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    return await stock_notify.running_low(db, ctx.organization_id, today, limit)


@router.get("/notifications")
async def notifications(
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    org = await db.get(Organization, ctx.organization_id)
    return await stock_notify.notifications(db, org, stock_notify.org_today(org))


# ---------------------------------------------------------------- Buy more: orders and arrivals

class OrderLineIn(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(gt=0)
    unit_cost_cents: int | None = Field(default=None, ge=0)


class OrderIn(BaseModel):
    supplier_id: uuid.UUID | None = None
    expected_date: date
    pay_method: Literal["cash", "mobile_money", "bank", "card"] | None = None  # None = on credit
    note: str | None = Field(default=None, max_length=500)
    items: list[OrderLineIn] = Field(min_length=1, max_length=so.MAX_ORDER_LINES)


@router.post("/orders", status_code=201)
async def create_order(
    body: OrderIn,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=100),
    ctx: OrgContext = Depends(require_permission("purchases.create")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    order, created = await so.create_order(
        db, organization_id=ctx.organization_id, user_id=ctx.user.id, today=today,
        supplier_id=body.supplier_id, expected_date=body.expected_date, pay_method=body.pay_method,
        lines=[so.OrderLine(i.product_id, i.quantity, i.unit_cost_cents) for i in body.items],
        note=body.note, idempotency_key=idempotency_key,
    )
    return {"id": str(order.id), "reference": order.reference, "created": created,
            "expected_date": order.expected_date.isoformat(), "items": len(body.items)}


@router.get("/pending")
async def pending(
    when: Literal["all", "today", "overdue", "upcoming"] = "all",
    supplier_id: uuid.UUID | None = None,
    category_id: uuid.UUID | None = None,
    order_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    return await so.pending_list(db, ctx.organization_id, today, when=when, supplier_id=supplier_id,
                                 category_id=category_id, q=q, order_id=order_id, limit=limit, offset=offset)


class ReceiveLineIn(BaseModel):
    item_id: uuid.UUID
    quantity: int | None = Field(default=None, gt=0)  # leave out = all that is still pending


class ReceiveIn(BaseModel):
    items: list[ReceiveLineIn] = Field(min_length=1, max_length=so.MAX_RECEIVE_LINES)


@router.post("/receive")
async def receive(
    body: ReceiveIn,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=80),
    ctx: OrgContext = Depends(require_permission("purchases.create")),
    db: AsyncSession = Depends(get_db),
):
    """Goods arrived: move them from Pending to On hand. One tap, part of an item, or thousands at once."""
    return await so.receive(db, organization_id=ctx.organization_id, user_id=ctx.user.id,
                            lines=[so.ReceiveLine(i.item_id, i.quantity) for i in body.items],
                            idempotency_key=idempotency_key)


class ItemsChangeIn(BaseModel):
    item_ids: list[uuid.UUID] = Field(min_length=1, max_length=so.MAX_RECEIVE_LINES)
    new_date: date | None = None
    cancel: bool = False


@router.post("/pending/change")
async def change_pending(
    body: ItemsChangeIn,
    ctx: OrgContext = Depends(require_permission("purchases.create")),
    db: AsyncSession = Depends(get_db),
):
    """New expected date, or stop waiting for what is left (the supplier won't bring it)."""
    if (body.new_date is None) == (not body.cancel):
        raise HTTPException(422, "Send a new date, or cancel.")
    today = await business_today(db, ctx.organization_id)
    n = await so.change_items(db, organization_id=ctx.organization_id, user_id=ctx.user.id, today=today,
                              item_ids=body.item_ids, new_date=body.new_date, cancel=body.cancel)
    return {"changed": n}


@router.get("/orders/{order_id}")
async def order_info(
    order_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    order = await db.scalar(select(StockOrder).where(StockOrder.id == order_id,
                                                     StockOrder.organization_id == ctx.organization_id))
    if order is None:
        raise HTTPException(404, "Order not found")
    return {"id": str(order.id), "reference": order.reference, "status": order.status,
            "expected_date": order.expected_date.isoformat(), "pay_method": order.pay_method}


class MatchIn(BaseModel):
    names: list[str] = Field(min_length=1, max_length=so.MAX_ORDER_LINES)


@router.post("/order-file")
async def read_order_file(
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_permission("inventory.view")),
):
    """Read an order list from Excel, CSV, Word or PDF: one line per product with how many and the buying price.
    Returns plain lines ("name or barcode, quantity, cost") that the order form then matches to products."""
    from fastapi.concurrency import run_in_threadpool
    from app.services.product_reader import MAX_FILE_BYTES, read_upload

    data = await file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(422, "The file is too big. Split it into smaller files.")
    try:
        res = await run_in_threadpool(read_upload, file.filename or "", data)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    lines = []
    for r in res.rows:
        who = (r.get("barcode") or r.get("sku") or r.get("name") or "").strip()
        if not who:
            continue
        qty = (r.get("opening_stock") or "1").replace(",", "").strip() or "1"
        cost = (r.get("cost_price") or "").replace(",", "").strip()
        lines.append(f"{who}, {qty}" + (f", {cost}" if cost else ""))
    if not lines:
        raise HTTPException(422, "No products found in this file. Put one product per row: name, how many, buying price.")
    return {"lines": lines, "count": len(lines)}


@router.post("/match")
async def match_products(
    body: MatchIn,
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    """Find products from what the owner typed: exact barcode, SKU or name first, then a single close name."""
    from sqlalchemy import func, or_

    tokens = [t.strip() for t in body.names]
    wanted = {t for t in tokens if t}
    lower = {t.lower() for t in wanted}
    rows = (await db.execute(select(Product).where(
        Product.organization_id == ctx.organization_id, Product.is_active.is_(True),
        or_(Product.barcode.in_(wanted), func.lower(Product.sku).in_(lower), func.lower(Product.name).in_(lower))))).scalars().all()
    by_bar = {p.barcode: p for p in rows if p.barcode}
    by_sku = {p.sku.lower(): p for p in rows if p.sku}
    by_name = {p.name.lower(): p for p in rows}
    out = []
    for t in tokens:
        p = by_bar.get(t) or by_sku.get(t.lower()) or by_name.get(t.lower())
        several = False
        if p is None and len(t) >= 3:
            close = (await db.execute(select(Product).where(
                Product.organization_id == ctx.organization_id, Product.is_active.is_(True),
                func.lower(Product.name).like(f"%{t.lower()}%")).limit(2))).scalars().all()
            p = close[0] if len(close) == 1 else None
            several = len(close) > 1
        out.append({"typed": t, "several": several, "product": None if p is None else {
            "id": str(p.id), "name": p.name, "unit": p.unit, "on_hand": int(p.stock_quantity or 0),
            "cost_cents": int(p.cost_price_cents or 0), "barcode": p.barcode}})
    return {"results": out}


# ---------------------------------------------------------------- alert emails

class AlertSettingsIn(BaseModel):
    email_enabled: bool = True
    emails: list[str] = Field(default_factory=list, max_length=5)
    sms_enabled: bool = True
    phones: list[str] = Field(default_factory=list, max_length=3)


async def _settings_out(db: AsyncSession, ctx: OrgContext, s: StockAlertSettings | None) -> dict:
    org = await db.get(Organization, ctx.organization_id)
    emails, phones = await stock_notify.recipients(db, org, s)
    recent = (await db.execute(select(StockAlertLog).where(StockAlertLog.organization_id == ctx.organization_id)
                               .order_by(StockAlertLog.updated_at.desc()).limit(8))).scalars().all()
    return {"email_enabled": s.email_enabled if s else True, "emails": list(s.emails) if s else [],
            "sms_enabled": s.sms_enabled if s else True, "phones": list(s.phones) if s else [],
            "sends_to_emails": emails, "sends_to_phones": phones,
            "suggested_email": getattr(ctx.user, "email", None), "email_ready": settings.email_enabled,
            "sms_ready": sms_ready(),
            "last_sent_on": s.last_sent_on.isoformat() if s and s.last_sent_on else None,
            "recent": [{"kind": r.kind, "what": r.detail, "email": r.email_status, "sms": r.sms_status,
                        "when": r.updated_at.isoformat()} for r in recent]}


@router.get("/alert-settings")
async def get_alert_settings(
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    return await _settings_out(db, ctx, await db.get(StockAlertSettings, ctx.organization_id))


@router.put("/alert-settings")
async def put_alert_settings(
    body: AlertSettingsIn,
    ctx: OrgContext = Depends(require_permission("settings.manage")),
    db: AsyncSession = Depends(get_db),
):
    emails = list(dict.fromkeys(e.strip().lower() for e in body.emails if e.strip()))
    bad = [e for e in emails if not EMAIL.match(e)]
    if bad:
        raise HTTPException(422, f"This email doesn't look right: {bad[0]}")
    phones = list(dict.fromkeys(p for p in (clean_phone(x) for x in body.phones) if p))
    if len(phones) != len([x for x in body.phones if x.strip()]):
        raise HTTPException(422, "A phone number doesn't look right. Write it with the country code, e.g. +250 788 123 456.")
    s = await db.get(StockAlertSettings, ctx.organization_id)
    if s is None:
        s = StockAlertSettings(organization_id=ctx.organization_id, emails=[], phones=[])
        db.add(s)
    s.email_enabled = body.email_enabled
    s.emails = emails
    s.sms_enabled = body.sms_enabled
    s.phones = phones
    s.updated_at = datetime.utcnow()
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id,
                       action="stock_alerts.settings", target_type="organization", target_id=ctx.organization_id,
                       details={"email_enabled": body.email_enabled, "emails": len(emails),
                                "sms_enabled": body.sms_enabled, "phones": len(phones)})
    await db.commit()
    return await _settings_out(db, ctx, s)


@router.post("/alert-settings/test")
async def test_alert_email(
    ctx: OrgContext = Depends(require_permission("settings.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Send today's alert email now (or a short "it works" email when nothing needs attention)."""
    org = await db.get(Organization, ctx.organization_id)
    r = await stock_notify.check_org(db, org, force=True)
    if r["status"] == "no_channel":
        raise HTTPException(422, "There is no email address or phone number to send to, or sending isn't set up yet.")
    if r["status"] == "failed":
        raise HTTPException(503, "The message could not be sent. Try again in a few minutes.")
    return {"sent": True, "email": r["email"], "sms": r["sms"]}


@cron_router.post("/alerts/run")
async def run_alerts(
    x_cron_secret: str | None = Header(default=None, alias="X-Cron-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Called every hour by the scheduled GitHub Action. Each alert event is sent only once."""
    import hmac

    if not settings.cron_secret or not x_cron_secret or not hmac.compare_digest(settings.cron_secret, x_cron_secret):
        raise HTTPException(403, "Not allowed")
    result = await stock_notify.run_daily(db)
    # Also finalise yesterday's Business Health for businesses that have a provisional one.
    from app.models.health import HealthSnapshot
    from app.services import health as H

    org_ids = (await db.execute(select(HealthSnapshot.organization_id).where(HealthSnapshot.final.is_(False))
                                .distinct())).scalars().all()
    finalised = 0
    for oid in org_ids:
        org = await db.get(Organization, oid)
        if org is not None:
            finalised += await H.finalize_past(db, org, stock_notify.org_today(org))
    return {**result, "health_days_finalised": finalised}
