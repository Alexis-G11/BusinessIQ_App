"""Invoices and receipts: the list, the totals at the top, and each document ready to print.

Documents are made automatically when money moves (app/services/documents.py), so this
router only reads them, plus two small actions: issue an invoice for a paid sale, and
change an invoice's due date.
"""
import uuid
from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.customer import Customer
from app.models.organization import Organization
from app.models.payments import Payment, PaymentAllocation
from app.models.sales import Sale, SaleItem
from app.permissions import OrgContext, require_permission
from app.services.audit import record_audit_event
from app.services.documents import INVOICE, invoice_status, next_number

router = APIRouter(prefix="/api/v1/documents", tags=["documents"])


async def _today(db: AsyncSession, org_id: uuid.UUID) -> date:
    org = await db.get(Organization, org_id)
    return datetime.now(ZoneInfo((org.timezone if org else None) or "UTC")).date()


# ---------------------------------------------------------------- list

class DocumentRow(BaseModel):
    kind: Literal["invoice", "receipt"]
    number: str
    sale_id: uuid.UUID | None
    payment_id: uuid.UUID | None
    date: date
    due_date: date | None
    customer_id: uuid.UUID | None
    customer_name: str | None
    customer_phone: str | None
    items: str                     # "Rice 25kg ×1, Cooking Oil ×2 + 1 more", or "Payment for INV-2026-0042"
    total_cents: int               # invoice total, or the amount this receipt is for
    paid_cents: int
    balance_cents: int
    status: Literal["paid", "partial", "unpaid", "overdue"]
    payment_kind: Literal["sale", "installment", "final"] | None = None  # for receipts


class DocumentList(BaseModel):
    rows: list[DocumentRow]
    total: int


_DOCS_SQL = """
WITH docs AS (
  SELECT 'invoice' AS kind, s.invoice_number AS number, s.id AS sale_id, NULL::uuid AS payment_id,
         s.sale_date AS doc_date, s.created_at, s.due_date, s.customer_id,
         s.total_cents AS total, s.amount_paid_cents AS paid, s.total_cents - s.amount_paid_cents AS balance
  FROM sales s
  WHERE s.organization_id = :org AND s.status = 'completed' AND s.invoice_number IS NOT NULL
  UNION ALL
  SELECT 'receipt', s.receipt_number, s.id, NULL::uuid, s.sale_date, s.created_at, NULL::date, s.customer_id,
         s.total_cents, s.amount_paid_cents, 0
  FROM sales s
  WHERE s.organization_id = :org AND s.status = 'completed' AND s.receipt_number IS NOT NULL
  UNION ALL
  SELECT 'receipt', p.receipt_number, NULL::uuid, p.id, p.payment_date, p.created_at, NULL::date, p.customer_id,
         p.amount_cents, p.amount_cents, 0
  FROM payments p
  WHERE p.organization_id = :org AND p.receipt_number IS NOT NULL
),
shaped AS (
  SELECT d.*,
    CASE
      WHEN d.kind = 'receipt' THEN 'paid'
      WHEN d.balance <= 0 THEN 'paid'
      WHEN d.due_date < :today THEN 'overdue'
      WHEN d.paid > 0 THEN 'partial'
      ELSE 'unpaid'
    END AS status
  FROM docs d
)
SELECT x.*, c.name AS customer_name, c.phone AS customer_phone
FROM shaped x
LEFT JOIN customers c ON c.id = x.customer_id AND c.organization_id = :org
WHERE (:kind = 'all' OR x.kind = :kind)
  AND (:status = 'all' OR x.status = :status OR (:status = 'open' AND x.status IN ('unpaid', 'partial', 'overdue')))
  AND (:q = '' OR x.number ILIKE :like OR c.name ILIKE :like OR c.phone ILIKE :like)
  AND (CAST(:from_date AS date) IS NULL OR x.doc_date >= CAST(:from_date AS date))
  AND (CAST(:to_date AS date) IS NULL OR x.doc_date <= CAST(:to_date AS date))
  AND (CAST(:customer AS uuid) IS NULL OR x.customer_id = CAST(:customer AS uuid))
"""


@router.get("", response_model=DocumentList)
async def list_documents(
    kind: Literal["all", "invoice", "receipt"] = "all",
    status: Literal["all", "open", "paid", "partial", "unpaid", "overdue"] = "all",
    q: str = Query(default="", max_length=80),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    customer_id: uuid.UUID | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await _today(db, ctx.organization_id)
    params = {
        "org": ctx.organization_id, "today": today, "kind": kind, "status": status,
        "q": q.strip(), "like": f"%{q.strip()}%", "from_date": from_date, "to_date": to_date,
        "customer": customer_id,
    }
    total = int(await db.scalar(text(f"SELECT count(*) FROM ({_DOCS_SQL}) t"), params) or 0)
    rows = (await db.execute(
        text(_DOCS_SQL + " ORDER BY x.doc_date DESC, x.created_at DESC, x.number DESC LIMIT :limit OFFSET :offset"),
        {**params, "limit": limit, "offset": offset},
    )).mappings().all()

    sale_ids = [r["sale_id"] for r in rows if r["sale_id"]]
    payment_ids = [r["payment_id"] for r in rows if r["payment_id"]]
    items: dict[uuid.UUID, list[tuple[str, int]]] = {}
    if sale_ids:
        for sid, name, qty in (await db.execute(
            select(SaleItem.sale_id, SaleItem.product_name, SaleItem.quantity)
            .where(SaleItem.sale_id.in_(sale_ids)).order_by(SaleItem.sale_id, SaleItem.position.nulls_last(), SaleItem.product_name)
        )).all():
            items.setdefault(sid, []).append((name, int(qty)))
    paid_for: dict[uuid.UUID, list[tuple[str, uuid.UUID, int]]] = {}
    if payment_ids:
        for pid, number, ref, sid, amount in (await db.execute(
            select(PaymentAllocation.payment_id, Sale.invoice_number, Sale.reference, Sale.id, PaymentAllocation.amount_cents)
            .join(Sale, Sale.id == PaymentAllocation.reference_id)
            .where(PaymentAllocation.payment_id.in_(payment_ids), PaymentAllocation.reference_type == "sale")
        )).all():
            paid_for.setdefault(pid, []).append((number or ref or "a sale", sid, int(amount)))
    kinds = await _payment_kinds(db, payment_ids, paid_for)

    out = []
    for r in rows:
        if r["sale_id"]:
            lines = items.get(r["sale_id"], [])
            shown = ", ".join(f"{n} ×{q}" for n, q in lines[:2])
            summary = shown + (f" + {len(lines) - 2} more" if len(lines) > 2 else "")
        else:
            summary = "Payment for " + ", ".join(n for n, _, _ in paid_for.get(r["payment_id"], [])) if paid_for.get(r["payment_id"]) else "Payment received"
        out.append(DocumentRow(
            kind=r["kind"], number=r["number"], sale_id=r["sale_id"], payment_id=r["payment_id"], date=r["doc_date"],
            due_date=r["due_date"], customer_id=r["customer_id"], customer_name=r["customer_name"],
            customer_phone=r["customer_phone"], items=summary or "—", total_cents=int(r["total"]),
            paid_cents=int(r["paid"]), balance_cents=max(0, int(r["balance"])), status=r["status"],
            payment_kind=("sale" if r["sale_id"] else kinds.get(r["payment_id"], "installment")) if r["kind"] == "receipt" else None,
        ))
    return DocumentList(rows=out, total=total)


async def _payment_kinds(db: AsyncSession, payment_ids: list, paid_for: dict) -> dict:
    """'final' when this payment cleared the invoice it paid (it is the last payment on it), else 'installment'."""
    if not payment_ids:
        return {}
    sale_ids = {sid for allocs in paid_for.values() for _, sid, _ in allocs}
    if not sale_ids:
        return {}
    last: dict[uuid.UUID, uuid.UUID] = {}
    rows = (await db.execute(
        select(PaymentAllocation.reference_id, Payment.id)
        .join(Payment, Payment.id == PaymentAllocation.payment_id)
        .where(PaymentAllocation.reference_type == "sale", PaymentAllocation.reference_id.in_(sale_ids))
        .order_by(PaymentAllocation.reference_id, Payment.created_at, Payment.id)
    )).all()
    for sid, pid in rows:
        last[sid] = pid
    paid = {sid for (sid,) in (await db.execute(
        select(Sale.id).where(Sale.id.in_(sale_ids), Sale.amount_paid_cents >= Sale.total_cents))).all()}
    out = {}
    for pid in payment_ids:
        allocs = paid_for.get(pid, [])
        out[pid] = "final" if allocs and any(sid in paid and last.get(sid) == pid for _, sid, _ in allocs) else "installment"
    return out


# ---------------------------------------------------------------- totals at the top

class DocumentSummary(BaseModel):
    owed_cents: int               # still owed on all invoices
    open_invoices: int
    overdue_cents: int
    overdue_invoices: int
    due_this_week_cents: int
    collected_this_month_cents: int   # customer money received this month, at sale time or later
    receipts_this_month: int


@router.get("/summary", response_model=DocumentSummary)
async def summary(
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    org_id = ctx.organization_id
    today = await _today(db, org_id)
    month_start = today.replace(day=1)
    open_q = select(
        func.coalesce(func.sum(Sale.total_cents - Sale.amount_paid_cents), 0), func.count(Sale.id)
    ).where(Sale.organization_id == org_id, Sale.status == "completed", Sale.invoice_number.is_not(None),
            Sale.amount_paid_cents < Sale.total_cents)
    owed, n_open = (await db.execute(open_q)).one()
    overdue, n_overdue = (await db.execute(open_q.where(Sale.due_date < today))).one()
    week, _ = (await db.execute(open_q.where(Sale.due_date >= today, Sale.due_date <= date.fromordinal(today.toordinal() + 7)))).one()
    collected = await db.scalar(select(func.coalesce(func.sum(Payment.amount_cents), 0)).where(
        Payment.organization_id == org_id, Payment.direction == "in", Payment.customer_id.is_not(None) | Payment.id.in_(
            select(PaymentAllocation.payment_id).where(PaymentAllocation.reference_type == "sale")),
        Payment.payment_date >= month_start, Payment.payment_date <= today))
    sale_receipts = await db.scalar(select(func.count(Sale.id)).where(
        Sale.organization_id == org_id, Sale.receipt_number.is_not(None), Sale.status == "completed",
        Sale.sale_date >= month_start))
    pay_receipts = await db.scalar(select(func.count(Payment.id)).where(
        Payment.organization_id == org_id, Payment.receipt_number.is_not(None), Payment.payment_date >= month_start))
    return DocumentSummary(
        owed_cents=int(owed), open_invoices=int(n_open), overdue_cents=int(overdue), overdue_invoices=int(n_overdue),
        due_this_week_cents=int(week), collected_this_month_cents=int(collected or 0),
        receipts_this_month=int(sale_receipts or 0) + int(pay_receipts or 0),
    )


# ---------------------------------------------------------------- one document, ready to print

class Party(BaseModel):
    name: str
    lines: list[str] = []      # address, phone, email, tax ID: whatever is known


class DocLine(BaseModel):
    description: str
    quantity: int | None
    unit_price_cents: int | None
    amount_cents: int


class DocPayment(BaseModel):
    date: date
    receipt_number: str | None
    method: str
    amount_cents: int
    payment_id: uuid.UUID | None


class DocumentOut(BaseModel):
    kind: Literal["invoice", "receipt"]
    number: str
    title: str                 # INVOICE, RECEIPT, PAYMENT RECEIPT
    status: Literal["paid", "partial", "unpaid", "overdue"]
    issue_date: date
    due_date: date | None
    business: Party
    customer: Party | None
    lines: list[DocLine]
    subtotal_cents: int
    discount_cents: int
    tax_cents: int
    total_cents: int
    paid_cents: int
    balance_cents: int
    payments: list[DocPayment]
    currency: str
    currency_exponent: int
    note: str | None           # how to pay, thank-you line
    sale_id: uuid.UUID | None
    payment_id: uuid.UUID | None
    sale_reference: str | None
    related: list[dict] = []   # other documents: the invoice a receipt paid, receipts of an invoice
    customer_phone: str | None = None
    customer_id: uuid.UUID | None = None


def _business(org: Organization) -> Party:
    lines = []
    addr = (org.address or {}).get("formatted") if isinstance(org.address, dict) else None
    for v in (addr, org.phone, org.email, f"Tax ID: {org.tax_identifier}" if org.tax_identifier else None):
        if v:
            lines.append(str(v))
    return Party(name=org.legal_name or org.name, lines=lines)


def _customer(c: Customer | None) -> Party | None:
    if c is None:
        return None
    return Party(name=c.name, lines=[v for v in (c.address, c.phone, c.email) if v])


async def _sale_parts(db: AsyncSession, org_id: uuid.UUID, sale: Sale):
    lines = [
        DocLine(description=i.product_name or "Item", quantity=int(i.quantity), unit_price_cents=int(i.unit_price_cents),
                amount_cents=int(i.quantity) * int(i.unit_price_cents))
        for i in (await db.execute(select(SaleItem).where(SaleItem.sale_id == sale.id)
                                   .order_by(SaleItem.position.nulls_last(), SaleItem.product_name))).scalars().all()
    ]
    pays = (await db.execute(
        select(Payment.payment_date, Payment.receipt_number, Payment.method, PaymentAllocation.amount_cents, Payment.id)
        .join(PaymentAllocation, PaymentAllocation.payment_id == Payment.id)
        .where(PaymentAllocation.reference_type == "sale", PaymentAllocation.reference_id == sale.id,
               Payment.organization_id == org_id)
        .order_by(Payment.payment_date, Payment.created_at)
    )).all()
    payments = [DocPayment(date=d, receipt_number=r, method=m, amount_cents=int(a), payment_id=pid) for d, r, m, a, pid in pays]
    return lines, payments


async def _load_sale(db: AsyncSession, org_id: uuid.UUID, sale_id: uuid.UUID) -> Sale:
    sale = await db.get(Sale, sale_id)
    if sale is None or sale.organization_id != org_id:
        raise HTTPException(status_code=404, detail="Sale not found")
    return sale


@router.get("/sale/{sale_id}", response_model=DocumentOut)
async def sale_document(
    sale_id: uuid.UUID,
    as_kind: Literal["auto", "invoice", "receipt"] = Query(default="auto", alias="as"),
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    """The invoice or receipt of a sale. `as=invoice` shows a paid sale's invoice once one was issued."""
    org = await db.get(Organization, ctx.organization_id)
    sale = await _load_sale(db, ctx.organization_id, sale_id)
    customer = await db.get(Customer, sale.customer_id) if sale.customer_id else None
    lines, payments = await _sale_parts(db, ctx.organization_id, sale)
    today = await _today(db, ctx.organization_id)
    want = as_kind
    if want == "auto":
        want = "invoice" if sale.invoice_number else "receipt"
    if want == "invoice" and not sale.invoice_number:
        raise HTTPException(status_code=404, detail="This sale has no invoice. Issue one first.")
    if want == "receipt" and not sale.receipt_number:
        raise HTTPException(status_code=404, detail="This sale was not paid in full at once, so it has an invoice and payment receipts.")
    related = [{"kind": "receipt", "number": p.receipt_number, "payment_id": str(p.payment_id)} for p in payments if p.receipt_number]
    if want == "invoice" and sale.receipt_number:
        related.insert(0, {"kind": "receipt", "number": sale.receipt_number, "sale_id": str(sale.id)})
    if want == "receipt" and sale.invoice_number:
        related.insert(0, {"kind": "invoice", "number": sale.invoice_number, "sale_id": str(sale.id)})
    return DocumentOut(
        kind=want,
        number=sale.invoice_number if want == "invoice" else sale.receipt_number,
        title="INVOICE" if want == "invoice" else "RECEIPT",
        status=invoice_status(sale.total_cents, sale.amount_paid_cents, sale.due_date, today) if want == "invoice" else "paid",
        issue_date=sale.sale_date,
        due_date=sale.due_date if want == "invoice" else None,
        business=_business(org),
        customer=_customer(customer),
        lines=lines,
        subtotal_cents=int(sale.subtotal_cents), discount_cents=int(sale.discount_cents), tax_cents=int(sale.tax_cents),
        total_cents=int(sale.total_cents), paid_cents=int(sale.amount_paid_cents),
        balance_cents=max(0, int(sale.total_cents - sale.amount_paid_cents)),
        payments=payments,
        currency=org.currency.upper(), currency_exponent=org.currency_exponent,
        note=org.document_note,
        sale_id=sale.id, payment_id=None, sale_reference=sale.reference, related=related,
        customer_phone=customer.phone if customer else None, customer_id=customer.id if customer else None,
    )


@router.get("/payment/{payment_id}", response_model=DocumentOut)
async def payment_document(
    payment_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    """The receipt for a customer payment (an installment or the final payment)."""
    org = await db.get(Organization, ctx.organization_id)
    pay = await db.get(Payment, payment_id)
    if pay is None or pay.organization_id != ctx.organization_id or not pay.receipt_number:
        raise HTTPException(status_code=404, detail="Receipt not found")
    customer = await db.get(Customer, pay.customer_id) if pay.customer_id else None
    allocs = (await db.execute(
        select(Sale, PaymentAllocation.amount_cents)
        .join(PaymentAllocation, PaymentAllocation.reference_id == Sale.id)
        .where(PaymentAllocation.payment_id == pay.id, PaymentAllocation.reference_type == "sale")
        .order_by(Sale.sale_date, Sale.created_at)
    )).all()
    lines, related, left_after = [], [], 0
    for sale, amount in allocs:
        number = sale.invoice_number or sale.reference or "sale"
        # What was still owed on that invoice right after this payment
        paid_until = await db.scalar(
            select(func.coalesce(func.sum(PaymentAllocation.amount_cents), 0))
            .join(Payment, Payment.id == PaymentAllocation.payment_id)
            .where(PaymentAllocation.reference_type == "sale", PaymentAllocation.reference_id == sale.id,
                   (Payment.created_at < pay.created_at) | (Payment.id == pay.id))
        )
        left = max(0, int(sale.total_cents) - int(paid_until or 0))
        left_after += left
        lines.append(DocLine(
            description=f"Payment for invoice {number}", quantity=None,
            unit_price_cents=None, amount_cents=int(amount)))
        related.append({"kind": "invoice", "number": number, "sale_id": str(sale.id), "left_after_cents": left,
                        "total_cents": int(sale.total_cents)})
    return DocumentOut(
        kind="receipt",
        number=pay.receipt_number,
        title="PAYMENT RECEIPT",
        status="paid",
        issue_date=pay.payment_date,
        due_date=None,
        business=_business(org),
        customer=_customer(customer),
        lines=lines,
        subtotal_cents=int(pay.amount_cents), discount_cents=0, tax_cents=0,
        total_cents=int(pay.amount_cents), paid_cents=int(pay.amount_cents),
        balance_cents=left_after,
        payments=[DocPayment(date=pay.payment_date, receipt_number=pay.receipt_number, method=pay.method,
                             amount_cents=int(pay.amount_cents), payment_id=pay.id)],
        currency=org.currency.upper(), currency_exponent=org.currency_exponent,
        note=org.document_note,
        sale_id=None, payment_id=pay.id, sale_reference=None, related=related,
        customer_phone=customer.phone if customer else None, customer_id=customer.id if customer else None,
    )


# ---------------------------------------------------------------- actions

@router.post("/sale/{sale_id}/invoice", response_model=DocumentOut)
async def issue_invoice(
    sale_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """Give a paid sale an invoice too (marked PAID), e.g. when the customer needs one for their records."""
    sale = await _load_sale(db, ctx.organization_id, sale_id)
    if sale.status != "completed":
        raise HTTPException(status_code=409, detail="This sale was refunded or cancelled")
    if not sale.invoice_number:
        sale.invoice_number = await next_number(db, ctx.organization_id, INVOICE, sale.sale_date)
        sale.due_date = sale.due_date or sale.sale_date
        record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id,
                           action="invoice.issued", target_type="sale", target_id=sale.id,
                           details={"invoice_number": sale.invoice_number})
        await db.commit()
    return await sale_document(sale_id, "invoice", ctx, db)


class DueDateIn(BaseModel):
    due_date: date


@router.patch("/sale/{sale_id}/due-date", response_model=DocumentOut)
async def set_due_date(
    sale_id: uuid.UUID,
    body: DueDateIn,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    sale = await _load_sale(db, ctx.organization_id, sale_id)
    if not sale.invoice_number:
        raise HTTPException(status_code=409, detail="Only invoices have a due date")
    if body.due_date < sale.sale_date:
        raise HTTPException(status_code=422, detail="The due date cannot be before the sale date")
    old = sale.due_date
    sale.due_date = body.due_date
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id,
                       action="invoice.due_date_changed", target_type="sale", target_id=sale.id,
                       details={"from": old.isoformat() if old else None, "to": body.due_date.isoformat()})
    await db.commit()
    return await sale_document(sale_id, "invoice", ctx, db)


# ---------------------------------------------------------------- what's printed on documents

class DocumentSettings(BaseModel):
    invoice_due_days: int = Field(ge=0, le=365)
    document_note: str | None = Field(default=None, max_length=600)


@router.get("/settings", response_model=DocumentSettings)
async def get_settings(ctx: OrgContext = Depends(require_permission("sales.view")), db: AsyncSession = Depends(get_db)):
    org = await db.get(Organization, ctx.organization_id)
    return DocumentSettings(invoice_due_days=org.invoice_due_days, document_note=org.document_note)


@router.put("/settings", response_model=DocumentSettings)
async def put_settings(
    body: DocumentSettings,
    ctx: OrgContext = Depends(require_permission("settings.manage")),
    db: AsyncSession = Depends(get_db),
):
    org = await db.get(Organization, ctx.organization_id)
    org.invoice_due_days = body.invoice_due_days
    org.document_note = (body.document_note or "").strip() or None
    await db.commit()
    return DocumentSettings(invoice_due_days=org.invoice_due_days, document_note=org.document_note)
