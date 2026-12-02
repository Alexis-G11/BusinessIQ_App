"""Receivables (money customers owe) and Payables (money owed to suppliers): registers, aging, statements.

Outstanding amounts come from the documents (invoices, purchases, expense bills) and their payments;
statements come from the ledger lines tagged with the customer or supplier, so they always agree
with the balance sheet.
"""
import io
import uuid
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.customer import Customer
from app.models.expenses import Expense, ExpenseCategory
from app.models.payments import Payment
from app.models.purchases import Purchase
from app.models.sales import Sale
from app.models.supplier import Supplier
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today
from app.services.health import targets_for

router = APIRouter(prefix="/api/v1/owed", tags=["receivables", "payables"])
BUCKETS = [("not_due", "Not yet due"), ("d1_30", "1–30 days overdue"), ("d31_60", "31–60 days overdue"),
           ("d61_90", "61–90 days overdue"), ("d90", "More than 90 days overdue")]


def _bucket(days_late: int) -> str:
    if days_late <= 0:
        return "not_due"
    if days_late <= 30:
        return "d1_30"
    if days_late <= 60:
        return "d31_60"
    if days_late <= 90:
        return "d61_90"
    return "d90"


def _status(amount: int, paid: int, due: date | None, today: date) -> str:
    if paid >= amount:
        return "paid"
    if due and due < today:
        return "overdue"
    return "partial" if paid else "unpaid"


def _summarise(docs: list[dict], today: date, period_paid: int, paid_label: str) -> dict:
    open_docs = [d for d in docs if d["balance_cents"] > 0]
    aging = {k: {"label": l, "amount_cents": 0, "count": 0} for k, l in BUCKETS}
    for d in open_docs:
        b = aging[_bucket(d["days_overdue"])]
        b["amount_cents"] += d["balance_cents"]
        b["count"] += 1
    due_in = lambda n: sum(d["balance_cents"] for d in open_docs if d["due_date"] and date.fromisoformat(d["due_date"]) <= today + timedelta(days=n))
    return {
        "total_cents": sum(d["balance_cents"] for d in open_docs),
        "overdue_cents": sum(d["balance_cents"] for d in open_docs if d["days_overdue"] > 0),
        "due_7_cents": due_in(7), "due_30_cents": due_in(30),
        paid_label: period_paid, "open_count": len(open_docs),
        "aging": [{"key": k, **v} for k, v in aging.items()],
    }


def _group(docs: list[dict], key: str, name: str, extra: dict) -> list[dict]:
    out: dict[str, dict] = {}
    for d in docs:
        if d["balance_cents"] <= 0:
            continue
        g = out.setdefault(d[key] or "none", {"id": d[key], "name": d[name] or "No name", "phone": extra.get(d[key]),
                                              "owed_cents": 0, "overdue_cents": 0, "count": 0, "oldest_due": None})
        g["owed_cents"] += d["balance_cents"]
        g["overdue_cents"] += d["balance_cents"] if d["days_overdue"] > 0 else 0
        g["count"] += 1
        if d["due_date"] and (g["oldest_due"] is None or d["due_date"] < g["oldest_due"]):
            g["oldest_due"] = d["due_date"]
    return sorted(out.values(), key=lambda g: (-g["overdue_cents"], -g["owed_cents"]))


def _filter(docs, status, q, from_date, to_date):
    if status == "open":
        docs = [d for d in docs if d["balance_cents"] > 0]
    elif status in ("overdue", "paid", "partial", "unpaid"):
        docs = [d for d in docs if d["status"] == status]
    if from_date:
        docs = [d for d in docs if d["date"] >= from_date.isoformat() or (d["balance_cents"] > 0 and status != "paid")]
    if to_date:
        docs = [d for d in docs if d["date"] <= to_date.isoformat()]
    if q:
        ql = q.lower()
        docs = [d for d in docs if ql in (d.get("number") or "").lower() or ql in (d.get("party") or "").lower()]
    return docs


# ---------------------------------------------------------------- receivables

async def _receivable_docs(db, org_id, today, customer_id=None, since: date | None = None):
    cond = [Sale.organization_id == org_id, Sale.status == "completed", Sale.customer_id.is_not(None),
            or_(Sale.total_cents > Sale.amount_paid_cents, Sale.invoice_number.is_not(None))]
    if customer_id:
        cond.append(Sale.customer_id == customer_id)
    if since:
        cond.append(or_(Sale.total_cents > Sale.amount_paid_cents, Sale.sale_date >= since))
    rows = (await db.execute(
        select(Sale.id, func.coalesce(Sale.invoice_number, Sale.reference), Sale.customer_id, Customer.name, Customer.phone,
               Sale.sale_date, Sale.due_date, Sale.total_cents, Sale.amount_paid_cents)
        .select_from(Sale).join(Customer, Customer.id == Sale.customer_id).where(*cond)
        .order_by(Sale.sale_date.desc()).limit(5000))).all()
    docs, phones = [], {}
    for sid, num, cid, cname, phone, d, due, total, paid in rows:
        due = due or d
        late = max(0, (today - due).days) if paid < total else 0
        phones[str(cid)] = phone
        docs.append({"id": str(sid), "number": num, "party_id": str(cid), "party": cname, "date": d.isoformat(),
                     "due_date": due.isoformat(), "amount_cents": total, "paid_cents": paid, "balance_cents": total - paid,
                     "status": _status(total, paid, due, today), "days_overdue": late, "kind": "invoice"})
    return docs, phones


@router.get("/receivables")
async def receivables(
    from_date: date | None = Query(default=None, alias="from"), to_date: date | None = Query(default=None, alias="to"),
    status: Literal["all", "open", "overdue", "paid", "partial", "unpaid"] = "open",
    customer_id: uuid.UUID | None = None, q: str | None = Query(default=None, max_length=100),
    ctx: OrgContext = Depends(require_permission("sales.view")), db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    docs, phones = await _receivable_docs(db, ctx.organization_id, today, customer_id, from_date)
    p_from, p_to = from_date or today - timedelta(days=29), to_date or today
    collected = await db.scalar(select(func.coalesce(func.sum(Payment.amount_cents), 0)).where(
        Payment.organization_id == ctx.organization_id, Payment.direction == "in", Payment.customer_id.is_not(None),
        Payment.payment_date >= p_from, Payment.payment_date <= p_to, *( [Payment.customer_id == customer_id] if customer_id else [])))
    summary = _summarise(docs, today, int(collected or 0), "collected_cents")
    summary["period"] = {"from": p_from.isoformat(), "to": p_to.isoformat()}
    shown = _filter(docs, status, q, from_date, to_date)
    return {"summary": summary, "parties": _group(docs, "party_id", "party", phones), "documents": shown[:1000],
            "total_documents": len(shown), "as_of": today.isoformat()}


# ---------------------------------------------------------------- payables

async def _payable_docs(db, org_id, today, terms: int, supplier_id=None, since: date | None = None):
    pc = [Purchase.organization_id == org_id, Purchase.status == "received", Purchase.supplier_id.is_not(None)]
    ec = [Expense.organization_id == org_id, Expense.supplier_id.is_not(None)]
    if supplier_id:
        pc.append(Purchase.supplier_id == supplier_id)
        ec.append(Expense.supplier_id == supplier_id)
    if since:
        pc.append(or_(Purchase.total_cents > Purchase.amount_paid_cents, Purchase.purchase_date >= since))
        ec.append(or_(Expense.amount_cents > Expense.amount_paid_cents, Expense.incurred_at >= since))
    else:
        pc.append(Purchase.total_cents > Purchase.amount_paid_cents)
        ec.append(Expense.amount_cents > Expense.amount_paid_cents)
    prow = (await db.execute(
        select(Purchase.id, Purchase.reference, Purchase.supplier_id, Supplier.name, Supplier.phone, Purchase.purchase_date,
               Purchase.due_date, Purchase.total_cents, Purchase.amount_paid_cents)
        .join(Supplier, Supplier.id == Purchase.supplier_id).where(*pc).limit(5000))).all()
    erow = (await db.execute(
        select(Expense.id, Expense.reference, Expense.supplier_id, Supplier.name, Supplier.phone, Expense.incurred_at,
               Expense.due_date, Expense.amount_cents, Expense.amount_paid_cents, Expense.description, ExpenseCategory.name)
        .join(Supplier, Supplier.id == Expense.supplier_id)
        .outerjoin(ExpenseCategory, ExpenseCategory.id == Expense.category_id).where(*ec).limit(5000))).all()
    docs, phones = [], {}
    for kind, rows in (("purchase", prow), ("bill", erow)):
        for r in rows:
            did, num, sid, sname, phone, d, due, total, paid = r[:9]
            due = due or d + timedelta(days=terms)
            phones[str(sid)] = phone
            docs.append({"id": str(did), "number": num, "party_id": str(sid), "party": sname, "date": d.isoformat(),
                         "due_date": due.isoformat(), "amount_cents": total, "paid_cents": paid, "balance_cents": total - paid,
                         "status": _status(total, paid, due, today), "days_overdue": max(0, (today - due).days) if paid < total else 0,
                         "kind": kind, "description": (r[9] or r[10]) if kind == "bill" else "Stock bought"})
    docs.sort(key=lambda d: d["date"], reverse=True)
    return docs, phones


@router.get("/payables")
async def payables(
    from_date: date | None = Query(default=None, alias="from"), to_date: date | None = Query(default=None, alias="to"),
    status: Literal["all", "open", "overdue", "paid", "partial", "unpaid"] = "open",
    supplier_id: uuid.UUID | None = None, q: str | None = Query(default=None, max_length=100),
    ctx: OrgContext = Depends(require_permission("purchases.view")), db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    terms = int((await targets_for(db, ctx.organization_id)).supplier_terms_days)
    docs, phones = await _payable_docs(db, ctx.organization_id, today, terms, supplier_id, from_date)
    p_from, p_to = from_date or today - timedelta(days=29), to_date or today
    paid = await db.scalar(select(func.coalesce(func.sum(Payment.amount_cents), 0)).where(
        Payment.organization_id == ctx.organization_id, Payment.direction == "out", Payment.supplier_id.is_not(None),
        Payment.payment_date >= p_from, Payment.payment_date <= p_to, *([Payment.supplier_id == supplier_id] if supplier_id else [])))
    summary = _summarise(docs, today, int(paid or 0), "paid_cents")
    summary["period"] = {"from": p_from.isoformat(), "to": p_to.isoformat()}
    summary["fully_paid_count"] = sum(1 for d in docs if d["status"] == "paid")
    shown = _filter(docs, status, q, from_date, to_date)
    return {"summary": summary, "parties": _group(docs, "party_id", "party", phones), "documents": shown[:1000],
            "total_documents": len(shown), "as_of": today.isoformat()}


# ---------------------------------------------------------------- statements

async def _statement(db, org_id, code: str, party_col, party_id, from_date: date, to_date: date, sign: int):
    base = (select(JournalEntry.entry_date, JournalEntry.entry_number, JournalEntry.description, JournalEntry.source_type,
                   JournalEntry.source_id, JournalLine.debit, JournalLine.credit)
            .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalEntry.organization_id == org_id, JournalEntry.status == "posted", Account.account_code == code,
                   party_col == party_id))
    net = func.coalesce(func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)), 0)
    opening = await db.scalar(select(net).select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                              .join(Account, Account.id == JournalLine.account_id)
                              .where(JournalEntry.organization_id == org_id, JournalEntry.status == "posted",
                                     Account.account_code == code, party_col == party_id, JournalEntry.entry_date < from_date))
    rows = (await db.execute(base.where(JournalEntry.entry_date >= from_date, JournalEntry.entry_date <= to_date)
                             .order_by(JournalEntry.entry_date, JournalEntry.entry_number))).all()
    bal = sign * float(opening or 0)
    lines = []
    for d, num, desc, st, sid, dr, cr in rows:
        change = sign * (float(dr or 0) - float(cr or 0))
        bal += change
        lines.append({"date": d.isoformat(), "entry": num, "description": desc, "source_type": st,
                      "source_id": str(sid) if sid else None,
                      "increase": round(max(change, 0), 2), "decrease": round(max(-change, 0), 2), "balance": round(bal, 2)})
    return {"opening": round(sign * float(opening or 0), 2), "closing": round(bal, 2), "lines": lines,
            "from": from_date.isoformat(), "to": to_date.isoformat()}


@router.get("/receivables/statement/{customer_id}")
async def customer_statement(
    customer_id: uuid.UUID, from_date: date = Query(alias="from"), to_date: date = Query(alias="to"),
    ctx: OrgContext = Depends(require_permission("sales.view")), db: AsyncSession = Depends(get_db),
):
    c = await db.scalar(select(Customer).where(Customer.id == customer_id, Customer.organization_id == ctx.organization_id))
    if c is None:
        raise HTTPException(404, "Customer not found")
    st = await _statement(db, ctx.organization_id, "1100", JournalLine.customer_id, customer_id, from_date, to_date, 1)
    return {**st, "party": {"name": c.name, "phone": c.phone, "email": c.email, "address": c.address}, "kind": "customer"}


@router.get("/payables/statement/{supplier_id}")
async def supplier_statement(
    supplier_id: uuid.UUID, from_date: date = Query(alias="from"), to_date: date = Query(alias="to"),
    ctx: OrgContext = Depends(require_permission("purchases.view")), db: AsyncSession = Depends(get_db),
):
    s = await db.scalar(select(Supplier).where(Supplier.id == supplier_id, Supplier.organization_id == ctx.organization_id))
    if s is None:
        raise HTTPException(404, "Supplier not found")
    st = await _statement(db, ctx.organization_id, "2000", JournalLine.supplier_id, supplier_id, from_date, to_date, -1)
    return {**st, "party": {"name": s.name, "phone": s.phone, "email": getattr(s, "email", None), "address": getattr(s, "address", None)},
            "kind": "supplier"}


# ---------------------------------------------------------------- Excel

@router.get("/{which}.xlsx")
async def register_xlsx(
    which: Literal["receivables", "payables"],
    ctx: OrgContext = Depends(require_permission("reports.view")), db: AsyncSession = Depends(get_db),
):
    from openpyxl import Workbook
    from openpyxl.styles import Font

    today = await business_today(db, ctx.organization_id)
    if which == "receivables":
        docs, _ = await _receivable_docs(db, ctx.organization_id, today)
    else:
        docs, _ = await _payable_docs(db, ctx.organization_id, today, int((await targets_for(db, ctx.organization_id)).supplier_terms_days))
    docs = [d for d in docs if d["balance_cents"] > 0]
    wb = Workbook()
    ws = wb.active
    ws.title = "Receivables" if which == "receivables" else "Payables"
    ws.append([("Money customers owe" if which == "receivables" else "Money owed to suppliers") + f" at {today.isoformat()}"])
    ws["A1"].font = Font(bold=True, size=13)
    head = ["Number", "Customer" if which == "receivables" else "Supplier", "Date", "Due", "Amount", "Paid", "Still owed", "Status", "Days overdue"]
    ws.append(head)
    for c in ws[2]:
        c.font = Font(bold=True)
    num = "#,##0" if ctx.currency_exponent == 0 else "#,##0.00"
    for d in docs:
        ws.append([d["number"], d["party"], d["date"], d["due_date"], d["amount_cents"] / 100, d["paid_cents"] / 100,
                   d["balance_cents"] / 100, d["status"], d["days_overdue"]])
        for col in (5, 6, 7):
            ws.cell(ws.max_row, col).number_format = num
    for col, w in zip("ABCDEFGHI", (16, 30, 12, 12, 14, 14, 14, 10, 12)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="businessiq-{which}-{today}.xlsx"'})
