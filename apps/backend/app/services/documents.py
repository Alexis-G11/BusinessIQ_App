"""Invoice and receipt numbers.

Rules (applied when money moves, so documents are never forgotten):
- A sale paid in full when it is made: a receipt, RCT-<year>-0001.
- A sale not fully paid when it is made: an invoice, INV-<year>-0001, with a due date.
- Every later customer payment: its own receipt, from the same RCT series.
- A paid sale can still be given an invoice (marked PAID) when a customer asks.

Numbers come from one counter row per business, kind and year, bumped with
INSERT ... ON CONFLICT ... RETURNING, so two sales at the same moment never share one.
"""
import uuid
from datetime import date, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

INVOICE = "INV"
RECEIPT = "RCT"


async def next_number(db: AsyncSession, organization_id: uuid.UUID, kind: str, day: date) -> str:
    n = await db.scalar(
        text(
            "INSERT INTO document_counters (organization_id, kind, year, last_number) "
            "VALUES (:org, :kind, :year, 1) "
            "ON CONFLICT (organization_id, kind, year) "
            "DO UPDATE SET last_number = document_counters.last_number + 1 "
            "RETURNING last_number"
        ),
        {"org": organization_id, "kind": kind, "year": day.year},
    )
    return f"{kind}-{day.year}-{int(n):04d}"


async def number_new_sale(db: AsyncSession, sale, *, due_days: int, due_date: date | None = None) -> None:
    """Give a just-made sale its receipt or invoice number."""
    if sale.amount_paid_cents >= sale.total_cents:
        sale.receipt_number = await next_number(db, sale.organization_id, RECEIPT, sale.sale_date)
    else:
        sale.invoice_number = await next_number(db, sale.organization_id, INVOICE, sale.sale_date)
        sale.due_date = due_date or (sale.sale_date + timedelta(days=max(0, due_days)))


async def number_payment(db: AsyncSession, payment) -> None:
    payment.receipt_number = await next_number(db, payment.organization_id, RECEIPT, payment.payment_date)


def invoice_status(total_cents: int, paid_cents: int, due: date | None, today: date) -> str:
    """paid | overdue | partial | unpaid, as owners say it."""
    if paid_cents >= total_cents:
        return "paid"
    if due is not None and due < today:
        return "overdue"
    return "partial" if paid_cents > 0 else "unpaid"


async def generate_sku(db: AsyncSession, organization_id: uuid.UUID, name: str) -> str:
    """A short unique product code from the name: "White Rice" -> WHI-00042."""
    import re

    letters = re.sub(r"[^A-Za-z0-9]", "", name or "").upper()[:3] or "PRD"
    letters = letters.ljust(3, "X")
    for _ in range(20):
        n = await db.scalar(
            text(
                "INSERT INTO document_counters (organization_id, kind, year, last_number) "
                "VALUES (:org, 'SKU', 0, 1) "
                "ON CONFLICT (organization_id, kind, year) "
                "DO UPDATE SET last_number = document_counters.last_number + 1 "
                "RETURNING last_number"
            ),
            {"org": organization_id},
        )
        sku = f"{letters}-{int(n):05d}"
        clash = await db.scalar(text(
            "SELECT 1 FROM products WHERE organization_id = :org AND lower(sku) = lower(:sku) LIMIT 1"),
            {"org": organization_id, "sku": sku})
        if not clash:
            return sku
    raise RuntimeError("could not make a unique SKU")
