"""Customer returns: goods come back from a sale, and the customer gets money back or owes less.

Books (one balanced entry):
  Dr Sales returns and refunds (4900)   the value returned (at the price paid, after the sale's discount)
  Cr Cash / Bank                         when money is given back
  Cr Accounts receivable (1100)          when it reduces what the customer still owes on that sale
  Dr Inventory (1200) / Cr Cost of goods sold (5000) at the cost recorded on the sale, when goods go back on the shelf
The return is saved as its own record (status "refunded", linked to the sale), so the original sale is never changed
except for what is still owed on it, when the return is set against that.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting import Account
from app.models.inventory import InventoryTransaction
from app.models.organization import Organization
from app.models.payments import Payment, PaymentAllocation
from app.models.product import Product
from app.models.sales import Sale, SaleItem
from app.money import cents_to_decimal
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.services.audit import record_audit_event

METHOD_ACCOUNT = {"cash": "1000", "bank": "1010", "card": "1010", "mobile_money": "1010"}


@dataclass(frozen=True)
class ReturnLine:
    product_id: uuid.UUID
    quantity: int


async def create_return(
    db: AsyncSession, *, organization_id: uuid.UUID, user_id: uuid.UUID, sale_id: uuid.UUID,
    lines: list[ReturnLine], refund: str, restock: bool, note: str | None, idempotency_key: str,
) -> tuple[Sale, bool]:
    existing = await db.scalar(select(Sale).where(Sale.organization_id == organization_id, Sale.idempotency_key == idempotency_key))
    if existing is not None:
        return existing, False
    if refund not in (*METHOD_ACCOUNT, "credit"):
        raise HTTPException(422, "Choose how the customer is paid back.")
    sale = await db.scalar(select(Sale).where(Sale.id == sale_id, Sale.organization_id == organization_id).with_for_update())
    if sale is None or sale.status != "completed":
        raise HTTPException(404, "Sale not found")
    if not lines:
        raise HTTPException(422, "Choose what is being returned.")
    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"sale:{organization_id}"})

    items = (await db.execute(select(SaleItem).where(SaleItem.sale_id == sale.id))).scalars().all()
    by_product: dict[uuid.UUID, list[SaleItem]] = {}
    for it in items:
        by_product.setdefault(it.product_id, []).append(it)
    returned = dict((await db.execute(
        select(SaleItem.product_id, func.sum(SaleItem.quantity)).join(Sale, Sale.id == SaleItem.sale_id)
        .where(Sale.return_of_id == sale.id, Sale.status == "refunded").group_by(SaleItem.product_id))).all())
    # The sale's discount is spread over its lines, so a return gives back what was actually paid for the goods.
    ratio = Decimal(sale.total_cents - sale.tax_cents) / Decimal(sale.subtotal_cents) if sale.subtotal_cents else Decimal(1)

    plan = []
    value = cost = gross = 0
    for ln in lines:
        sold = by_product.get(ln.product_id)
        if not sold:
            raise HTTPException(422, "That product is not on this sale.")
        qty_sold = sum(i.quantity for i in sold)
        left = qty_sold - int(returned.get(ln.product_id) or 0)
        if ln.quantity <= 0 or ln.quantity > left:
            raise HTTPException(422, f"{sold[0].product_name}: you can return up to {left}.")
        unit_price, unit_cost = sold[0].unit_price_cents, sold[0].unit_cost_cents or 0
        line_value = int((Decimal(ln.quantity * unit_price) * ratio).quantize(Decimal(1)))
        plan.append((sold[0], ln.quantity, line_value, unit_cost))
        value += line_value
        gross += ln.quantity * unit_price
        cost += ln.quantity * unit_cost
    owed = sale.total_cents - sale.amount_paid_cents
    if refund == "credit" and value > owed:
        raise HTTPException(422, f"The customer only owes {cents_to_decimal(owed):,.2f} on this sale. Give the rest back in money.")

    org = await db.get(Organization, organization_id)
    day = datetime.now(ZoneInfo(org.timezone or "UTC")).date()
    count = await db.scalar(select(func.count()).select_from(Sale).where(Sale.organization_id == organization_id))
    ret = Sale(organization_id=organization_id, customer_id=sale.customer_id, reference=f"R-{count + 1:06d}",
               sale_date=day, status="refunded", subtotal_cents=gross, discount_cents=gross - value, tax_cents=0,
               total_cents=value, amount_paid_cents=value if refund != "credit" else 0, payment_status="paid",
               notes=(note or "").strip() or f"Return from {sale.receipt_number or sale.invoice_number or sale.reference}",
               created_by=user_id, idempotency_key=idempotency_key, return_of_id=sale.id)
    db.add(ret)
    await db.flush()
    products = {p.id: p for p in (await db.execute(select(Product).where(
        Product.organization_id == organization_id, Product.id.in_([p[0].product_id for p in plan])).with_for_update())).scalars()}
    for pos, (item, qty, line_value, unit_cost) in enumerate(plan, start=1):
        db.add(SaleItem(sale_id=ret.id, product_id=item.product_id, product_name=item.product_name, position=pos,
                        quantity=qty, unit_price_cents=item.unit_price_cents, unit_cost_cents=unit_cost))
        if restock:
            p = products[item.product_id]
            p.stock_quantity = (p.stock_quantity or 0) + qty
            db.add(InventoryTransaction(organization_id=organization_id, product_id=p.id, movement_type="return",
                                        quantity_change=qty, resulting_quantity=p.stock_quantity, reference_type="sale",
                                        reference_id=ret.id, created_by=user_id, reason="customer_return"))
    if refund == "credit":
        sale.amount_paid_cents += value  # set against what the customer still owes on the sale
        sale.payment_status = "paid" if sale.amount_paid_cents >= sale.total_cents else "partial"
    else:
        pay = Payment(organization_id=organization_id, customer_id=None, method=refund, amount_cents=value, direction="out",
                      payment_date=day, note=f"Refund {ret.reference}", created_by=user_id)
        db.add(pay)
        await db.flush()
        db.add(PaymentAllocation(payment_id=pay.id, reference_type="sale", reference_id=ret.id, amount_cents=value))

    codes = {"4900", "1100", "1200", "5000", *METHOD_ACCOUNT.values()}
    acct = dict((await db.execute(select(Account.account_code, Account.id).where(
        Account.organization_id == organization_id, Account.account_code.in_(codes)))).all())
    if "4900" not in acct:
        raise HTTPException(500, "Accounting is not set up for returns in this business")
    v = cents_to_decimal(value)
    lines_in = [JournalLineInput(acct["4900"], debit=v, description="Goods returned"),
                JournalLineInput(acct["1100"] if refund == "credit" else acct[METHOD_ACCOUNT[refund]], credit=v,
                                 customer_id=sale.customer_id if refund == "credit" else None)]
    if restock and cost:
        c = cents_to_decimal(cost)
        lines_in += [JournalLineInput(acct["1200"], debit=c, description="Returned goods back in stock"),
                     JournalLineInput(acct["5000"], credit=c)]
    await create_and_post_journal_entry(db, organization_id, day, lines_in, description=f"Return {ret.reference}",
                                        source_type="sale", source_id=ret.id, posted_by=user_id, commit=False)
    record_audit_event(db, organization_id=organization_id, actor_user_id=user_id, action="sale.returned",
                       target_type="sale", target_id=sale.id,
                       details={"return": ret.reference, "value_cents": value, "refund": refund, "restock": restock})
    await db.commit()
    return ret, True
