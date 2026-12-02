"""Pending arrivals: order goods, see what is coming, and check them in when they arrive.

The rules, in the owner's words:
- Ordered goods are "Pending". They are not stock yet: they can't be sold and are not On hand.
- When goods arrive the owner ticks them (one item, part of one, a whole order, or everything
  except what is missing). What arrived becomes a normal received purchase, so On hand, the
  buying price, what is owed to the supplier and the books are updated exactly as for any purchase.
- How the goods are paid for is chosen once, when ordering: paid when they arrive (cash, mobile
  money, bank or card), or on credit (owed to the supplier, shown in Payables).
- Status of what is still pending: Pending (date in the future), Due today, Overdue.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime

from fastapi import HTTPException
from sqlalchemy import and_, case, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.product import Product, ProductCategory
from app.models.purchases import Purchase
from app.models.stock_orders import StockOrder, StockOrderItem
from app.models.supplier import Supplier
from app.services.audit import record_audit_event
from app.services.documents import next_number
from app.services.purchases_calc import MAX_QUANTITY
from app.services.purchases_service import PurchaseLineInput, _purchase_by_key, create_purchase

ORDER_KIND = "ORD"
MAX_ORDER_LINES = 5000
MAX_RECEIVE_LINES = 20000
PAY_METHODS = {"cash", "mobile_money", "bank", "card"}

OPEN_QTY = StockOrderItem.quantity - StockOrderItem.received_quantity - StockOrderItem.cancelled_quantity


def open_qty(item: StockOrderItem) -> int:
    return int(item.quantity) - int(item.received_quantity or 0) - int(item.cancelled_quantity or 0)


def pending_status(expected: date, today: date) -> str:
    """pending | due_today | overdue: for goods still waiting."""
    if expected < today:
        return "overdue"
    if expected == today:
        return "due_today"
    return "pending"


def stock_status(on_hand: int, alert_at: int) -> str:
    """The traffic light: out (red), low (yellow), in (green)."""
    if on_hand <= 0:
        return "out"
    if on_hand <= alert_at:
        return "low"
    return "in"


@dataclass(frozen=True)
class OrderLine:
    product_id: uuid.UUID
    quantity: int
    unit_cost_cents: int | None = None


# ---------------------------------------------------------------- ordering

async def create_order(
    db: AsyncSession, *, organization_id: uuid.UUID, user_id: uuid.UUID, today: date,
    supplier_id: uuid.UUID | None, expected_date: date, pay_method: str | None,
    lines: list[OrderLine], note: str | None, idempotency_key: str,
) -> tuple[StockOrder, bool]:
    existing = await db.scalar(select(StockOrder).where(
        StockOrder.organization_id == organization_id, StockOrder.idempotency_key == idempotency_key))
    if existing is not None:
        return existing, False
    if not lines:
        raise HTTPException(422, "Add at least one product to the order.")
    if len(lines) > MAX_ORDER_LINES:
        raise HTTPException(422, f"An order can have up to {MAX_ORDER_LINES:,} products. Split it in two.")
    if expected_date < today:
        raise HTTPException(422, "The expected date can't be in the past. If the goods already came, choose "
                                 "\"It has already arrived\".")
    if pay_method is not None and pay_method not in PAY_METHODS:
        raise HTTPException(422, "Choose how you will pay.")
    if pay_method is None and supplier_id is None:
        raise HTTPException(422, "To buy on credit, choose the supplier, so BusinessIQ knows who you owe.")
    if supplier_id is not None and await db.scalar(select(Supplier.id).where(
            Supplier.id == supplier_id, Supplier.organization_id == organization_id)) is None:
        raise HTTPException(404, "Supplier not found")

    merged: dict[uuid.UUID, list] = {}
    for ln in lines:
        if ln.quantity <= 0 or ln.quantity > MAX_QUANTITY:
            raise HTTPException(422, "Each quantity must be more than 0.")
        if ln.unit_cost_cents is not None and ln.unit_cost_cents < 0:
            raise HTTPException(422, "A buying price can't be below 0.")
        if ln.product_id in merged:
            merged[ln.product_id][0] += ln.quantity
            if ln.unit_cost_cents is not None:
                merged[ln.product_id][1] = ln.unit_cost_cents
        else:
            merged[ln.product_id] = [ln.quantity, ln.unit_cost_cents]
    products = {p.id: p for p in (await db.execute(select(Product).where(
        Product.organization_id == organization_id, Product.id.in_(list(merged))))).scalars()}
    missing = set(merged) - set(products)
    if missing:
        raise HTTPException(404, "One or more products were not found.")
    for pid in merged:
        if not products[pid].is_active:
            raise HTTPException(409, f"'{products[pid].name}' is archived and can't be ordered.")

    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                     {"k": f"stock-order:{organization_id}:{idempotency_key}"})
    existing = await db.scalar(select(StockOrder).where(
        StockOrder.organization_id == organization_id, StockOrder.idempotency_key == idempotency_key))
    if existing is not None:
        return existing, False

    order = StockOrder(
        organization_id=organization_id, supplier_id=supplier_id,
        reference=await next_number(db, organization_id, ORDER_KIND, today),
        order_date=today, expected_date=expected_date, pay_method=pay_method, status="open",
        note=(note or "").strip() or None, idempotency_key=idempotency_key, created_by=user_id,
    )
    db.add(order)
    await db.flush()
    db.add_all([
        StockOrderItem(
            order_id=order.id, organization_id=organization_id, product_id=pid, position=i,
            quantity=qty, received_quantity=0, cancelled_quantity=0, expected_date=expected_date,
            unit_cost_cents=cost if cost is not None else int(products[pid].cost_price_cents or 0),
        )
        for i, (pid, (qty, cost)) in enumerate(merged.items())
    ])
    record_audit_event(db, organization_id=organization_id, actor_user_id=user_id, action="stock_order.created",
                       target_type="stock_order", target_id=order.id,
                       details={"reference": order.reference, "items": len(merged), "expected": expected_date.isoformat()})
    await db.commit()
    return order, True


# ---------------------------------------------------------------- receiving

@dataclass(frozen=True)
class ReceiveLine:
    item_id: uuid.UUID
    quantity: int | None = None  # None = everything still pending on this line


async def receive(
    db: AsyncSession, *, organization_id: uuid.UUID, user_id: uuid.UUID,
    lines: list[ReceiveLine], idempotency_key: str,
) -> dict:
    """Check in goods. Each order becomes one received purchase for what arrived.

    Safe to retry with the same Idempotency-Key: orders already done for this key are skipped.
    Orders are saved one by one, so if one fails (say a product was archived), the others stay saved.
    """
    if not lines:
        raise HTTPException(422, "Choose what arrived.")
    if len(lines) > MAX_RECEIVE_LINES:
        raise HTTPException(422, f"Up to {MAX_RECEIVE_LINES:,} items at a time.")
    wanted = {ln.item_id: ln.quantity for ln in lines}
    order_ids = (await db.execute(
        select(StockOrderItem.order_id).where(
            StockOrderItem.organization_id == organization_id, StockOrderItem.id.in_(list(wanted)))
        .distinct())).scalars().all()
    if not order_ids:
        raise HTTPException(404, "These items were not found.")
    await db.rollback()  # end the read; each order below runs in its own transaction

    done_orders: list[str] = []
    problems: list[str] = []
    for oid in sorted(order_ids):
        key = f"{idempotency_key}:{oid}"[:128]
        try:
            await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                             {"k": f"stock-receive:{organization_id}:{key}"})
            if await _purchase_by_key(db, organization_id, key) is not None:
                await db.rollback()
                continue  # already received with this key
            order = await db.scalar(select(StockOrder).where(
                StockOrder.id == oid, StockOrder.organization_id == organization_id).with_for_update())
            items = (await db.execute(select(StockOrderItem).where(
                StockOrderItem.order_id == oid).order_by(StockOrderItem.position).with_for_update())).scalars().all()
            now = datetime.utcnow()
            purchase_lines: list[PurchaseLineInput] = []
            for it in items:
                if it.id not in wanted:
                    continue
                left = open_qty(it)
                qty = left if wanted[it.id] is None else int(wanted[it.id])
                if qty <= 0:
                    if wanted[it.id] is not None and wanted[it.id] <= 0:
                        raise HTTPException(422, "The quantity that arrived must be more than 0.")
                    continue  # nothing left to receive on this line
                if qty > left:
                    raise HTTPException(422, f"More arrived than is still pending on {order.reference}.")
                it.received_quantity = int(it.received_quantity) + qty
                it.last_received_at = now
                purchase_lines.append(PurchaseLineInput(it.product_id, qty, int(it.unit_cost_cents)))
            if not purchase_lines:
                await db.rollback()
                continue
            if all(open_qty(it) == 0 for it in items):
                order.status = "done"
            total = sum(l.quantity * l.unit_cost_cents for l in purchase_lines)
            await create_purchase(
                db, organization_id=organization_id, user_id=user_id, items=purchase_lines,
                supplier_id=order.supplier_id,
                amount_paid_cents=total if order.pay_method else 0,
                payment_method=order.pay_method if (order.pay_method and total) else None,
                purchase_date=None, note=f"Arrived from order {order.reference}",
                idempotency_key=key, order_id=order.id,
            )  # commits the received quantities together with the purchase
            done_orders.append(order.reference)
        except HTTPException as exc:
            await db.rollback()
            problems.append(str(exc.detail))
    # Recount from what was actually saved, so the numbers are right even after a failure.
    return {"orders_received": done_orders, "problems": problems,
            **(await _received_counts(db, organization_id, list(wanted)))}


async def _received_counts(db: AsyncSession, organization_id: uuid.UUID, item_ids: list[uuid.UUID]) -> dict:
    row = (await db.execute(select(
        func.count().filter(OPEN_QTY == 0), func.coalesce(func.sum(OPEN_QTY), 0)).where(
        StockOrderItem.organization_id == organization_id, StockOrderItem.id.in_(item_ids)))).one()
    return {"items_complete": int(row[0] or 0), "units_still_pending": int(row[1] or 0)}


async def change_items(
    db: AsyncSession, *, organization_id: uuid.UUID, user_id: uuid.UUID, today: date,
    item_ids: list[uuid.UUID], new_date: date | None = None, cancel: bool = False,
) -> int:
    """Give pending items a new expected date, or stop waiting for them (cancel what is left)."""
    if not item_ids:
        raise HTTPException(422, "Choose the items.")
    if new_date is not None and new_date < today:
        raise HTTPException(422, "The new date can't be in the past.")
    items = (await db.execute(select(StockOrderItem).where(
        StockOrderItem.organization_id == organization_id, StockOrderItem.id.in_(item_ids),
        OPEN_QTY > 0).with_for_update())).scalars().all()
    for it in items:
        if cancel:
            it.cancelled_quantity = int(it.cancelled_quantity) + open_qty(it)
        elif new_date is not None:
            it.expected_date = new_date
    order_ids = {it.order_id for it in items}
    await db.flush()
    for oid in order_ids:
        left = await db.scalar(select(func.coalesce(func.sum(OPEN_QTY), 0)).where(StockOrderItem.order_id == oid))
        if not left:
            got = await db.scalar(select(func.coalesce(func.sum(StockOrderItem.received_quantity), 0))
                                  .where(StockOrderItem.order_id == oid))
            order = await db.get(StockOrder, oid)
            order.status = "done" if got else "cancelled"
        elif new_date is not None:
            order = await db.get(StockOrder, oid)
            order.expected_date = await db.scalar(select(func.min(StockOrderItem.expected_date)).where(
                StockOrderItem.order_id == oid, OPEN_QTY > 0))
    record_audit_event(db, organization_id=organization_id, actor_user_id=user_id,
                       action="stock_order.cancelled_items" if cancel else "stock_order.new_date",
                       target_type="stock_order_items", target_id=None,
                       details={"items": len(items), **({"date": new_date.isoformat()} if new_date else {})})
    await db.commit()
    return len(items)


# ---------------------------------------------------------------- lists

def _pending_filters(organization_id, when, supplier_id, category_id, q, order_id, today):
    conds = [StockOrderItem.organization_id == organization_id, OPEN_QTY > 0]
    if when == "today":
        conds.append(StockOrderItem.expected_date == today)
    elif when == "overdue":
        conds.append(StockOrderItem.expected_date < today)
    elif when == "upcoming":
        conds.append(StockOrderItem.expected_date > today)
    if supplier_id:
        conds.append(StockOrder.supplier_id == supplier_id)
    if category_id:
        conds.append(Product.category_id == category_id)
    if order_id:
        conds.append(StockOrderItem.order_id == order_id)
    if q and q.strip():
        term = q.strip()
        like = f"%{term.lower()}%"
        conds.append(or_(func.lower(Product.name).like(like), Product.sku == term, Product.barcode == term,
                         func.lower(StockOrder.reference) == term.lower()))
    return conds


async def pending_list(
    db: AsyncSession, organization_id: uuid.UUID, today: date, *, when: str = "all",
    supplier_id: uuid.UUID | None = None, category_id: uuid.UUID | None = None, q: str | None = None,
    order_id: uuid.UUID | None = None, limit: int = 200, offset: int = 0,
) -> dict:
    conds = _pending_filters(organization_id, when, supplier_id, category_id, q, order_id, today)
    base = (select(StockOrderItem.id).join(StockOrder, StockOrder.id == StockOrderItem.order_id)
            .join(Product, Product.id == StockOrderItem.product_id).where(*conds))
    # Every matching id, so "Select all" can pick thousands without loading them all on screen.
    all_ids = [str(i) for i in (await db.execute(base.order_by(StockOrderItem.expected_date,
                                                              StockOrderItem.order_id, StockOrderItem.position)
                                                 .limit(MAX_RECEIVE_LINES))).scalars()]
    rows = (await db.execute(
        select(StockOrderItem, StockOrder.reference, StockOrder.supplier_id, Product.name, Product.unit,
               Product.sku, Product.barcode, Product.stock_quantity)
        .join(StockOrder, StockOrder.id == StockOrderItem.order_id)
        .join(Product, Product.id == StockOrderItem.product_id)
        .where(*conds)
        .order_by(StockOrderItem.expected_date, StockOrder.reference, StockOrderItem.position)
        .limit(limit).offset(offset))).all()
    items = [{
        "id": str(it.id), "order_id": str(it.order_id), "order_reference": ref, "product_id": str(it.product_id),
        "name": name, "unit": unit, "sku": sku, "barcode": barcode, "on_hand": int(stock or 0),
        "ordered": int(it.quantity), "received": int(it.received_quantity), "pending": open_qty(it),
        "unit_cost_cents": int(it.unit_cost_cents), "expected_date": it.expected_date.isoformat(),
        "status": pending_status(it.expected_date, today), "part_arrived": int(it.received_quantity) > 0,
    } for it, ref, _sup, name, unit, sku, barcode, stock in rows]

    # The orders these items belong to, with their totals for the same filters.
    groups = (await db.execute(
        select(StockOrder.id, StockOrder.reference, StockOrder.supplier_id, Supplier.name, StockOrder.pay_method,
               StockOrder.order_date, func.min(StockOrderItem.expected_date), func.count(),
               func.sum(OPEN_QTY), func.sum(OPEN_QTY * StockOrderItem.unit_cost_cents))
        .join(StockOrder, StockOrder.id == StockOrderItem.order_id)
        .join(Product, Product.id == StockOrderItem.product_id)
        .outerjoin(Supplier, Supplier.id == StockOrder.supplier_id)
        .where(*conds)
        .group_by(StockOrder.id, Supplier.name)
        .order_by(func.min(StockOrderItem.expected_date), StockOrder.reference))).all()
    orders = [{
        "id": str(oid), "reference": ref, "supplier_id": str(sid) if sid else None, "supplier_name": sname,
        "pay_method": pay, "order_date": od.isoformat(), "expected_date": exp.isoformat(),
        "status": pending_status(exp, today), "items": int(n), "units": int(u or 0), "value_cents": int(v or 0),
    } for oid, ref, sid, sname, pay, od, exp, n, u, v in groups]
    return {"total": len(all_ids), "item_ids": all_ids, "items": items, "orders": orders,
            "counts": await pending_counts(db, organization_id, today)}


async def pending_counts(db: AsyncSession, organization_id: uuid.UUID, today: date) -> dict:
    row = (await db.execute(select(
        func.count(),
        func.count().filter(StockOrderItem.expected_date == today),
        func.count().filter(StockOrderItem.expected_date < today),
        func.count(func.distinct(StockOrderItem.order_id)),
    ).where(StockOrderItem.organization_id == organization_id, OPEN_QTY > 0))).one()
    return {"pending": int(row[0]), "due_today": int(row[1]), "overdue": int(row[2]), "orders": int(row[3])}


def _pending_by_product(organization_id: uuid.UUID):
    return (select(StockOrderItem.product_id.label("product_id"),
                   func.sum(OPEN_QTY).label("pending"),
                   func.min(StockOrderItem.expected_date).label("next_date"))
            .where(StockOrderItem.organization_id == organization_id, OPEN_QTY > 0)
            .group_by(StockOrderItem.product_id).subquery())


async def stock_list(
    db: AsyncSession, organization_id: uuid.UUID, today: date, *, show: str = "all", q: str | None = None,
    category_id: uuid.UUID | None = None, product_id: uuid.UUID | None = None, limit: int = 100, offset: int = 0,
) -> dict:
    """All stock: On hand, Pending (with the date), Alert me at, and the traffic light."""
    pend = _pending_by_product(organization_id)
    pending = func.coalesce(pend.c.pending, 0)
    conds = [Product.organization_id == organization_id, Product.is_active.is_(True)]
    if show == "out":
        conds.append(Product.stock_quantity <= 0)
    elif show == "low":
        conds.append(and_(Product.stock_quantity > 0, Product.stock_quantity <= Product.reorder_level))
    elif show == "in":
        conds.append(Product.stock_quantity > Product.reorder_level)
    elif show == "pending":
        conds.append(pending > 0)
    if category_id:
        conds.append(Product.category_id == category_id)
    if product_id:
        conds.append(Product.id == product_id)
    if q and q.strip():
        term = q.strip()
        conds.append(or_(func.lower(Product.name).like(f"%{term.lower()}%"), Product.sku == term,
                         Product.barcode == term))
    order = case((Product.stock_quantity <= 0, 0), (Product.stock_quantity <= Product.reorder_level, 1), else_=2)
    rows = (await db.execute(
        select(Product, ProductCategory.name, pending, pend.c.next_date, func.count().over())
        .outerjoin(pend, pend.c.product_id == Product.id)
        .outerjoin(ProductCategory, ProductCategory.id == Product.category_id)
        .where(*conds)
        .order_by(order, Product.name)
        .limit(limit).offset(offset))).all()
    total = int(rows[0][4]) if rows else 0
    items = []
    for p, cat, pq, nd, _ in rows:
        on_hand = int(p.stock_quantity or 0)
        items.append({
            "product_id": str(p.id), "name": p.name, "sku": p.sku, "barcode": p.barcode, "unit": p.unit,
            "category": cat, "on_hand": on_hand, "pending": int(pq or 0),
            "next_arrival": nd.isoformat() if nd else None,
            "arrival_status": pending_status(nd, today) if nd else None,
            "alert_at": int(p.reorder_level or 0), "status": stock_status(on_hand, int(p.reorder_level or 0)),
            "value_cents": on_hand * int(p.cost_price_cents or 0) if on_hand > 0 else 0,
        })
    c = (await db.execute(select(
        func.count(),
        func.count().filter(Product.stock_quantity <= 0),
        func.count().filter(and_(Product.stock_quantity > 0, Product.stock_quantity <= Product.reorder_level)),
        func.count().filter(Product.stock_quantity > Product.reorder_level),
        func.coalesce(func.sum(case((Product.stock_quantity > 0, Product.stock_quantity * Product.cost_price_cents),
                                    else_=0)), 0),
    ).where(Product.organization_id == organization_id, Product.is_active.is_(True)))).one()
    with_pending = await db.scalar(select(func.count()).select_from(pend))
    return {"total": total, "items": items, "counts": {
        "all": int(c[0]), "out": int(c[1]), "low": int(c[2]), "in": int(c[3]), "pending": int(with_pending or 0),
        "value_cents": int(c[4] or 0)}}


async def pending_for_products(db: AsyncSession, organization_id: uuid.UUID, product_ids: list[uuid.UUID]) -> dict:
    if not product_ids:
        return {}
    pend = _pending_by_product(organization_id)
    rows = (await db.execute(select(pend.c.product_id, pend.c.pending, pend.c.next_date)
                             .where(pend.c.product_id.in_(product_ids)))).all()
    return {pid: (int(q or 0), d) for pid, q, d in rows}
