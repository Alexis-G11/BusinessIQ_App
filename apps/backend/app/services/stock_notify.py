"""What needs the owner today: stock that is out or running low, and goods due or late.

Used for the bell in BusinessIQ and for the one email a day (sent only when something needs them).
"""
from __future__ import annotations

import html
import logging
import uuid
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.organization import Organization
from app.models.product import Product
from app.models.stock_orders import StockAlertSettings, StockOrder, StockOrderItem
from app.models.supplier import Supplier
from app.plans import features_for
from app.services.email_sender import EmailError, send_email
from app.services.stock_orders import OPEN_QTY, pending_for_products

log = logging.getLogger(__name__)


def _day(iso: str) -> str:
    d = date.fromisoformat(iso)
    return f"{d:%a} {d.day} {d:%b}"


def org_today(org: Organization) -> date:
    return datetime.now(ZoneInfo(org.timezone or "UTC")).date()


async def arrivals(db: AsyncSession, org_id: uuid.UUID, today: date, limit: int = 50) -> dict:
    """Goods expected today and goods that are late, one line per item."""
    rows = (await db.execute(
        select(StockOrderItem.id, StockOrderItem.expected_date, OPEN_QTY, Product.name, Product.unit,
               StockOrder.reference, Supplier.name)
        .join(StockOrder, StockOrder.id == StockOrderItem.order_id)
        .join(Product, Product.id == StockOrderItem.product_id)
        .outerjoin(Supplier, Supplier.id == StockOrder.supplier_id)
        .where(StockOrderItem.organization_id == org_id, OPEN_QTY > 0, StockOrderItem.expected_date <= today)
        .order_by(StockOrderItem.expected_date.desc(), Product.name).limit(limit * 2))).all()
    counts = (await db.execute(select(
        func.count().filter(StockOrderItem.expected_date == today),
        func.count().filter(StockOrderItem.expected_date < today),
    ).where(StockOrderItem.organization_id == org_id, OPEN_QTY > 0))).one()
    today_items, late_items = [], []
    for iid, exp, qty, name, unit, ref, sup in rows:
        entry = {"item_id": str(iid), "name": name, "quantity": int(qty), "unit": unit or "",
                 "order": ref, "supplier": sup, "expected_date": exp.isoformat()}
        (today_items if exp == today else late_items).append(entry)
    return {"due_today": today_items[:limit], "overdue": late_items[:limit],
            "due_today_count": int(counts[0] or 0), "overdue_count": int(counts[1] or 0)}


async def running_low(db: AsyncSession, org_id: uuid.UUID, today: date, limit: int = 100) -> dict:
    """Out of stock and running low, with how much to buy (less what is already on the way)."""
    from app.routers.analytics import stock_alerts  # the shared reorder maths

    data = await stock_alerts(db, org_id, today, limit)
    ids = [uuid.UUID(i["product_id"]) for i in data["items"]]
    coming = await pending_for_products(db, org_id, ids)
    suppliers = dict((await db.execute(
        select(Product.id, Supplier.name).join(Supplier, Supplier.id == Product.supplier_id)
        .where(Product.id.in_(ids)))).all()) if ids else {}
    supplier_ids = dict((await db.execute(
        select(Product.id, Product.supplier_id).where(Product.id.in_(ids), Product.supplier_id.is_not(None)))).all()) if ids else {}
    items = []
    for i in data["items"]:
        pid = uuid.UUID(i["product_id"])
        pending, next_date = coming.get(pid, (0, None))
        buy = max(0, int(i["suggested_reorder"] or 0) - pending)
        status = "out" if i["stock"] <= 0 else ("low" if i["severity"] == "low_stock" else "soon")
        items.append({**i, "status": status, "pending": pending,
                      "next_arrival": next_date.isoformat() if next_date else None,
                      "buy": buy if buy > 0 else (0 if pending else max(1, int(i["reorder_level"] or 0))),
                      "supplier": suppliers.get(pid), "supplier_id": str(supplier_ids[pid]) if pid in supplier_ids else None})
    return {"items": items, "out_count": data["out_of_stock_count"],
            "low_count": max(0, data["low_stock_count"] - data["out_of_stock_count"]),
            "soon_count": data["stockout_risk_count"]}


async def notifications(db: AsyncSession, org: Organization, today: date) -> dict:
    """The bell: goods due or late first (each opens that item), then what is running low."""
    feats = features_for(org.subscription_status, org.plan)
    out: list[dict] = []
    count = 0
    nums = {"out": 0, "low": 0, "due_today": 0, "overdue": 0}
    if "purchases" in feats:
        a = await arrivals(db, org.id, today, limit=6)
        for e in a["due_today"]:
            out.append({"kind": "due_today", "item_id": e["item_id"],
                        "title": f"{e['name']} is expected to arrive today",
                        "detail": f"{e['quantity']:,} {e['unit']}".strip() + (f" from {e['supplier']}" if e["supplier"] else "")})
        for e in a["overdue"]:
            out.append({"kind": "overdue", "item_id": e["item_id"], "title": f"{e['name']} is late",
                        "detail": f"Was expected {_day(e['expected_date'])}" + (f" from {e['supplier']}" if e["supplier"] else "")})
        count += a["due_today_count"] + a["overdue_count"]
        nums["due_today"], nums["overdue"] = a["due_today_count"], a["overdue_count"]
    if "stock_alerts" in feats:
        row = (await db.execute(select(
            func.count().filter(Product.stock_quantity <= 0),
            func.count().filter(Product.stock_quantity > 0, Product.stock_quantity <= Product.reorder_level),
        ).where(Product.organization_id == org.id, Product.is_active.is_(True)))).one()
        out_n, low_n = int(row[0] or 0), int(row[1] or 0)
        if out_n:
            out.append({"kind": "out", "title": f"{out_n:,} product{'s' if out_n != 1 else ''} out of stock",
                        "detail": "Customers can't buy these now"})
        if low_n:
            out.append({"kind": "low", "title": f"{low_n:,} product{'s' if low_n != 1 else ''} running low",
                        "detail": "See how much to buy"})
        count += out_n + low_n
        nums["out"], nums["low"] = out_n, low_n
    return {"count": count, "items": out, **nums}


# ---------------------------------------------------------------- the daily email

def _li(text: str) -> str:
    return f'<li style="margin:0 0 6px">{text}</li>'


def _need(r: dict, qty) -> str:
    """What to do about one product, in a few words."""
    if r["buy"] <= 0 and r["pending"]:
        return f"{qty(r['pending'], r['unit'])} already on the way, nothing more to buy"
    on_way = f" ({qty(r['pending'], r['unit'])} already on the way)" if r["pending"] else ""
    return f"buy about {qty(r['buy'], r['unit'])}{on_way}"


def render_email(org_name: str, low: dict, arr: dict) -> tuple[str, str, str] | None:
    out = [i for i in low["items"] if i["status"] == "out"]
    lowi = [i for i in low["items"] if i["status"] in ("low", "soon")]
    if not (out or lowi or arr["due_today"] or arr["overdue"]):
        return None
    e = html.escape
    bits = []
    if out:
        bits.append(f"{low['out_count']} out of stock")
    if lowi:
        bits.append(f"{low['low_count'] + low['soon_count']} running low")
    if arr["due_today_count"]:
        bits.append(f"{arr['due_today_count']} arriving today")
    if arr["overdue_count"]:
        bits.append(f"{arr['overdue_count']} late")
    subject = f"{org_name}: " + ", ".join(bits)
    link = settings.app_url.rstrip("/")

    def qty(n, unit):
        return f"{n:,} {unit or ''}".strip()

    sections_html, sections_text = [], []

    def section(title, colour, rows_html, rows_text, more, url, button):
        extra = f'<p style="margin:4px 0 0;color:#667085">and {more:,} more</p>' if more > 0 else ""
        sections_html.append(
            f'<h2 style="font-size:17px;margin:22px 0 8px;color:{colour}">{e(title)}</h2>'
            f'<ul style="padding-left:20px;margin:0">{"".join(rows_html)}</ul>{extra}'
            f'<p style="margin:10px 0 0"><a href="{url}" style="background:#15803D;color:#fff;padding:9px 14px;'
            f'border-radius:8px;text-decoration:none;display:inline-block">{e(button)}</a></p>')
        sections_text.append(title.upper() + "\n" + "\n".join(f"- {r}" for r in rows_text)
                             + (f"\nand {more:,} more" if more > 0 else "") + f"\n{button}: {url}\n")

    if arr["due_today"]:
        rows = arr["due_today"][:15]
        section("Expected to arrive today", "#1D4ED8",
                [_li(f"<b>{e(r['name'])}</b>: {e(qty(r['quantity'], r['unit']))}"
                     + (f" from {e(r['supplier'])}" if r["supplier"] else "")) for r in rows],
                [f"{r['name']}: {qty(r['quantity'], r['unit'])}" + (f" from {r['supplier']}" if r["supplier"] else "")
                 for r in rows],
                arr["due_today_count"] - len(rows), f"{link}/stock?tab=buy&when=today", "Check them in")
    if arr["overdue"]:
        rows = arr["overdue"][:15]
        section("Late: expected before today", "#B42318",
                [_li(f"<b>{e(r['name'])}</b>: {e(qty(r['quantity'], r['unit']))}, expected {e(_day(r['expected_date']))}"
                     + (f" from {e(r['supplier'])}" if r["supplier"] else "")) for r in rows],
                [f"{r['name']}: {qty(r['quantity'], r['unit'])}, expected {_day(r['expected_date'])}" for r in rows],
                arr["overdue_count"] - len(rows), f"{link}/stock?tab=buy&when=overdue", "See late goods")
    if out:
        rows = out[:20]
        section("Out of stock", "#B42318",
                [_li(f"<b>{e(r['name'])}</b>: {e(_need(r, qty))}") for r in rows],
                [f"{r['name']}: {_need(r, qty)}" for r in rows],
                low["out_count"] - len(rows), f"{link}/stock?tab=low", "See what to buy")
    if lowi:
        rows = lowi[:20]
        section("Running low", "#B54708",
                [_li(f"<b>{e(r['name'])}</b>: {e(qty(r['stock'], r['unit']))} left, {e(_need(r, qty))}") for r in rows],
                [f"{r['name']}: {qty(r['stock'], r['unit'])} left, {_need(r, qty)}" for r in rows],
                low["low_count"] + low["soon_count"] - len(rows), f"{link}/stock?tab=low", "See what to buy")

    foot = ("You get this email once a day, only when something needs you. "
            "To change who gets it or turn it off: BusinessIQ, Stock, Running low.")
    body = (f'<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#101828;max-width:560px">'
            f'<p style="margin:0 0 4px;color:#667085">BusinessIQ stock alert</p>'
            f'<h1 style="font-size:21px;margin:0 0 6px">{e(org_name)}</h1>{"".join(sections_html)}'
            f'<p style="margin:26px 0 0;color:#667085;font-size:13px">{e(foot)}</p></div>')
    text = f"BusinessIQ stock alert: {org_name}\n\n" + "\n".join(sections_text) + "\n" + foot
    return subject, body, text


async def recipients(db: AsyncSession, org: Organization, s: StockAlertSettings | None) -> list[str]:
    return [x for x in (s.emails if s else []) if x]


async def send_for_org(db: AsyncSession, org: Organization, *, force: bool = False) -> str:
    """Send today's email for one business. Returns sent | nothing | already | off | no_email."""
    s = await db.get(StockAlertSettings, org.id)
    if not force and (s is None or not s.email_enabled):
        return "off"
    to = await recipients(db, org, s)
    if not to:
        return "no_email"
    today = org_today(org)
    if not force and s.last_sent_on == today:
        return "already"
    feats = features_for(org.subscription_status, org.plan)
    low = await running_low(db, org.id, today, 60) if "stock_alerts" in feats else {
        "items": [], "out_count": 0, "low_count": 0, "soon_count": 0}
    arr = await arrivals(db, org.id, today, 30) if "purchases" in feats else {
        "due_today": [], "overdue": [], "due_today_count": 0, "overdue_count": 0}
    mail = render_email(org.name, low, arr)
    if mail is None:
        if force:
            mail = (f"{org.name}: stock alerts are working",
                    f'<div style="font-family:Arial,sans-serif;font-size:15px">'
                    f"<p>This is a test from BusinessIQ for <b>{html.escape(org.name)}</b>.</p>"
                    "<p>Nothing needs you today: no stock is low and nothing is due. When something does, "
                    "you'll get an email like this once a day.</p></div>",
                    f"This is a test from BusinessIQ for {org.name}. Nothing needs you today.")
        else:
            return "nothing"
    await send_email(to, *mail)
    if not force and s is not None:
        s.last_sent_on = today
        await db.commit()
    return "sent"


async def run_daily(db: AsyncSession) -> dict:
    """Called once a day (and safe to call more often): each business gets at most one email a day."""
    org_ids = (await db.execute(select(StockAlertSettings.organization_id).where(
        StockAlertSettings.email_enabled.is_(True)))).scalars().all()
    result: dict[str, int] = {}
    for oid in org_ids:
        org = await db.get(Organization, oid)
        if org is None:
            continue
        try:
            status = await send_for_org(db, org)
        except EmailError as exc:
            log.warning("stock alert email for %s failed: %s", oid, exc)
            status = "failed"
            await db.rollback()
        result[status] = result.get(status, 0) + 1
    return result
